import { computed, effect, inject, Injectable, signal } from '@angular/core';
import { SUPABASE_CLIENT } from '../config/supabase.provider';
import {
  isWorkspaceTheme,
  unusedWorkspaceTheme,
} from '../core/ui/workspace-theme';
import { SupabaseSessionService } from '../features/auth/supabase-session.service';
import type { Project } from './project-data.service';
import type { Task } from './task-data.service';

export interface Workspace {
  id: string;
  name: string;
  kind: 'work' | 'private' | null;
  /** A preset key or a custom "#accent,#background" pair. */
  colorTheme: string;
}

type WorkspaceRow = {
  id: string;
  name: string;
  kind: Workspace['kind'];
  color_theme: string;
};

type MemberWorkspaceRow = { project_id: string; workspace_id: string };

export function effectiveWorkspaceId(
  project: Pick<
    Project,
    'id' | 'ownerId' | 'isInbox' | 'workspaceId' | 'ancestorId'
  >,
  userId: string | null,
  memberAssignments: ReadonlyMap<string, string>,
  privateWorkspaceId: string | null,
  projects: readonly Pick<Project, 'id' | 'ownerId' | 'ancestorId'>[] = []
): string | null {
  if (project.isInbox) return null;

  if (project.ownerId === userId)
    return project.workspaceId ?? privateWorkspaceId;
  const seen = new Set<string>();

  let current: Pick<Project, 'id' | 'ownerId' | 'ancestorId'> | undefined =
    project;

  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    const assignment = memberAssignments.get(current.id);

    if (assignment) return assignment;
    current = projects.find(
      (item) =>
        item.id === current?.ancestorId && item.ownerId === project.ownerId
    );
  }

  return privateWorkspaceId;
}

function themeStorageKey(userId: string): string {
  return `tickist-workspace-theme:${userId}`;
}

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // The theme is loaded again from the account next time.
  }
}

@Injectable({ providedIn: 'root' })
export class WorkspaceDataService {
  private readonly supabase = inject(SUPABASE_CLIENT, { optional: true });
  private readonly session = inject(SupabaseSessionService);
  private readonly rows = signal<Workspace[]>([]);
  private readonly memberAssignments = signal<Map<string, string>>(new Map());
  private readonly selectedId = signal<string | null>(null);
  private readonly loaded = signal(false);
  /** Last theme seen in this browser, shown until the workspaces load. */
  private readonly rememberedTheme = signal<string | null>(null);
  private themeWrites: Promise<unknown> = Promise.resolve();

  readonly list = this.rows.asReadonly();
  readonly selectedWorkspaceId = this.selectedId.asReadonly();
  readonly privateWorkspaceId = computed(
    () =>
      this.rows().find((workspace) => workspace.kind === 'private')?.id ?? null
  );

  /** Theme of the selected workspace; null means the standard colours. */
  readonly colorTheme = computed(() =>
    this.loaded()
      ? this.rows().find((workspace) => workspace.id === this.selectedId())
          ?.colorTheme ?? null
      : this.rememberedTheme()
  );

  constructor() {
    effect(() => {
      const userId = this.session.user()?.id;
      this.loaded.set(false);
      this.rememberedTheme.set(
        userId ? readStored(themeStorageKey(userId)) : null
      );
      this.rows.set([]);
      this.memberAssignments.set(new Map());
      this.selectedId.set(null);

      if (userId) void this.refresh(userId);
    });

    effect(() => {
      const userId = this.session.user()?.id;
      const theme = this.colorTheme();

      if (userId && this.loaded()) writeStored(themeStorageKey(userId), theme);
    });
  }

  async refresh(userId = this.session.user()?.id): Promise<void> {
    if (!this.supabase || !userId) return;

    const [workspaceResult, assignmentResult] = await Promise.all([
      this.supabase
        .from('workspaces')
        .select('id, name, kind, color_theme')
        .eq('owner_id', userId),
      this.supabase
        .from('member_project_workspaces')
        .select('project_id, workspace_id')
        .eq('user_id', userId),
    ]);

    if (this.session.user()?.id !== userId) return;

    if (workspaceResult.error || assignmentResult.error) {
      console.error(
        '[Workspaces] Failed to load workspaces',
        workspaceResult.error ?? assignmentResult.error
      );
      this.loaded.set(true);

      return;
    }

    // SAFETY: The workspace queries select the columns declared by WorkspaceRow and MemberWorkspaceRow.
    const workspaces = (workspaceResult.data as WorkspaceRow[])
      .map(({ id, name, kind, color_theme }) => ({
        id,
        name,
        kind,
        colorTheme: color_theme,
      }))
      .sort((a, b) => {
        const order = (kind: Workspace['kind']) =>
          kind === 'work' ? 0 : kind === 'private' ? 1 : 2;

        return order(a.kind) - order(b.kind) || a.name.localeCompare(b.name);
      });

    this.rows.set(workspaces);
    // SAFETY: The workspace queries select the columns declared by WorkspaceRow and MemberWorkspaceRow.
    this.memberAssignments.set(
      new Map(
        (assignmentResult.data as MemberWorkspaceRow[]).map((row) => [
          row.project_id,
          row.workspace_id,
        ])
      )
    );

    const storedId =
      typeof localStorage === 'undefined'
        ? null
        : localStorage.getItem(`tickist-workspace:${userId}`);

    this.selectedId.set(
      storedId && workspaces.some((workspace) => workspace.id === storedId)
        ? storedId
        : null
    );
    this.loaded.set(true);
  }

  select(workspaceId: string | null): void {
    const userId = this.session.user()?.id;

    if (
      !userId ||
      (workspaceId &&
        !this.rows().some((workspace) => workspace.id === workspaceId))
    )
      return;
    this.selectedId.set(workspaceId);

    if (typeof localStorage !== 'undefined') {
      if (workspaceId)
        localStorage.setItem(`tickist-workspace:${userId}`, workspaceId);
      else localStorage.removeItem(`tickist-workspace:${userId}`);
    }
  }

  workspaceFor(
    project: Project,
    projects: readonly Project[] = []
  ): string | null {
    return effectiveWorkspaceId(
      project,
      this.session.user()?.id ?? null,
      this.memberAssignments(),
      this.privateWorkspaceId(),
      projects
    );
  }

  includesProject(
    project: Project,
    projects: readonly Project[] = []
  ): boolean {
    return (
      project.isInbox ||
      this.selectedId() === null ||
      this.workspaceFor(project, projects) === this.selectedId()
    );
  }

  includesTask(task: Task, projects: readonly Project[]): boolean {
    if (!task.projectId || this.selectedId() === null) return true;
    const project = projects.find((item) => item.id === task.projectId);

    return project ? this.includesProject(project, projects) : false;
  }

  async create(name: string): Promise<string | null> {
    const userId = this.session.user()?.id;

    if (!this.supabase || !userId) return 'Sign in to create a workspace.';
    const trimmed = name.trim();

    if (!trimmed || trimmed.length > 80)
      return 'Use a name of 1 to 80 characters.';

    const { error } = await this.supabase.from('workspaces').insert({
      owner_id: userId,
      name: trimmed,
      color_theme: unusedWorkspaceTheme(
        this.rows().map((workspace) => workspace.colorTheme)
      ),
    });

    if (error)
      return error.code === '23505'
        ? 'A workspace with this name already exists.'
        : 'Could not create workspace.';
    await this.refresh(userId);

    return null;
  }

  async rename(workspaceId: string, name: string): Promise<string | null> {
    if (!this.supabase || !this.rows().some((row) => row.id === workspaceId))
      return 'Workspace not found.';
    const trimmed = name.trim();

    if (!trimmed || trimmed.length > 80)
      return 'Use a name of 1 to 80 characters.';

    const { error } = await this.supabase
      .from('workspaces')
      .update({ name: trimmed })
      .eq('id', workspaceId);

    if (error)
      return error.code === '23505'
        ? 'A workspace with this name already exists.'
        : 'Could not rename workspace.';
    await this.refresh();

    return null;
  }

  /** Shows the theme at once and restores the previous one if saving fails. */
  async setColorTheme(
    workspaceId: string,
    colorTheme: string
  ): Promise<string | null> {
    const client = this.supabase;

    const previous = this.rows().find(
      (workspace) => workspace.id === workspaceId
    )?.colorTheme;

    if (!client || previous === undefined) return 'Workspace not found.';

    if (!isWorkspaceTheme(colorTheme)) return 'Choose a valid color theme.';

    const show = (theme: string) =>
      this.rows.update((rows) =>
        rows.map((row) =>
          row.id === workspaceId ? { ...row, colorTheme: theme } : row
        )
      );

    show(colorTheme);

    // Saved one after another, so the last choice is also the stored one.
    const write = this.themeWrites.then(async () => {
      const { error } = await client
        .from('workspaces')
        .update({ color_theme: colorTheme })
        .eq('id', workspaceId);

      return error;
    });

    this.themeWrites = write;

    if (!(await write)) return null;

    const current = this.rows().find((row) => row.id === workspaceId);

    if (current?.colorTheme === colorTheme) show(previous);

    return 'Could not save the color theme.';
  }

  async assignSharedProjects(
    projectIds: readonly string[],
    workspaceId: string
  ): Promise<boolean> {
    const userId = this.session.user()?.id;

    if (
      !this.supabase ||
      !userId ||
      !this.rows().some((workspace) => workspace.id === workspaceId)
    )
      return false;

    const { error } = await this.supabase
      .from('member_project_workspaces')
      .upsert(
        projectIds.map((projectId) => ({
          project_id: projectId,
          user_id: userId,
          workspace_id: workspaceId,
        }))
      );

    if (error) return false;
    this.memberAssignments.update((current) => {
      const next = new Map(current);

      for (const projectId of projectIds) next.set(projectId, workspaceId);

      return next;
    });

    return true;
  }
}
