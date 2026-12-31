import { Location } from '@angular/common';
import { Injectable, inject, signal } from '@angular/core';
import { Params, Router, UrlTree } from '@angular/router';
import { Project } from '../../data/project-data.service';
import { Task } from '../../data/task-data.service';

export type ProjectComposerMode = 'create' | 'edit';

export type TaskComposerMode = 'create' | 'edit';

export interface ProjectComposerPreset {
  mode: ProjectComposerMode;
  project?: Project;
  defaults?: {
    projectType?: string;
    ancestorId?: string | null;
    color?: string;
    icon?: string;
  };
}

export interface TaskComposerPreset {
  mode: TaskComposerMode;
  task?: Task;
  defaults?: {
    projectId?: string | null;
    tags?: string[];
    priority?: string;
  };
}

export const TASK_COMPOSER_PARAM = 'task';

export const PROJECT_COMPOSER_PARAM = 'project';

export const NEW_COMPOSER_VALUE = 'new';

/** The composer dialog a URL asks for; `id` is null when creating. */
export interface ComposerRequest {
  kind: 'task' | 'project';
  id: string | null;
}

export function composerRequestFromUrl(url: string): ComposerRequest | null {
  if (!pathOf(url).startsWith('/app')) return null;

  const params = new URLSearchParams(queryOf(url));

  for (const kind of ['task', 'project'] as const) {
    const value = params.get(
      kind === 'task' ? TASK_COMPOSER_PARAM : PROJECT_COMPOSER_PARAM
    );

    if (value) {
      return { kind, id: value === NEW_COMPOSER_VALUE ? null : value };
    }
  }

  return null;
}

/**
 * Task and project composers are modal dialogs over the current view. The URL
 * carries which one is open (`?task=new`, `?task=<id>`, `?project=...`), so
 * reload, links and the browser's back button keep working.
 */
@Injectable({ providedIn: 'root' })
export class ComposerModalService {
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private readonly taskDefaultsSignal =
    signal<TaskComposerPreset['defaults']>(undefined);
  private readonly projectDefaultsSignal =
    signal<ProjectComposerPreset['defaults']>(undefined);
  // The URL a composer was opened over; closing then goes back in history.
  private openedOver: string | null = null;

  readonly taskDefaults = this.taskDefaultsSignal.asReadonly();
  readonly projectDefaults = this.projectDefaultsSignal.asReadonly();

  async openTaskModal(
    preset: TaskComposerPreset = { mode: 'create' }
  ): Promise<void> {
    if (preset.mode === 'edit' && preset.task) {
      await this.open(TASK_COMPOSER_PARAM, preset.task.id);

      return;
    }

    this.taskDefaultsSignal.set(
      withActiveProjectDefault(preset.defaults, this.router.url)
    );
    await this.open(TASK_COMPOSER_PARAM, NEW_COMPOSER_VALUE);
  }

  async closeTaskModal(): Promise<void> {
    await this.close();
  }

  async openProjectModal(preset: ProjectComposerPreset): Promise<void> {
    if (preset.mode === 'edit' && preset.project) {
      await this.open(PROJECT_COMPOSER_PARAM, preset.project.id);

      return;
    }

    this.projectDefaultsSignal.set(preset.defaults);
    await this.open(PROJECT_COMPOSER_PARAM, NEW_COMPOSER_VALUE);
  }

  async closeProjectModal(): Promise<void> {
    await this.close();
  }

  /** Default project for a new task opened straight from a URL. */
  taskDefaultsForUrl(url: string): TaskComposerPreset['defaults'] {
    return withActiveProjectDefault(undefined, url);
  }

  async close(): Promise<void> {
    const current = this.router.url;

    if (!composerRequestFromUrl(current)) return;

    const underlying = this.withComposerParam(current, null, null);
    const openedOver = this.openedOver;

    this.openedOver = null;

    if (openedOver === this.router.serializeUrl(underlying)) {
      this.location.back();

      return;
    }

    await this.router.navigateByUrl(underlying, { replaceUrl: true });
  }

  private async open(param: string, value: string): Promise<void> {
    const current = this.router.url;
    const alreadyOpen = composerRequestFromUrl(current) !== null;

    if (!alreadyOpen) {
      this.openedOver = this.router.serializeUrl(
        this.withComposerParam(current, null, null)
      );
    }

    await this.router.navigateByUrl(
      this.withComposerParam(current, param, value),
      { replaceUrl: alreadyOpen }
    );
  }

  private withComposerParam(
    url: string,
    param: string | null,
    value: string | null
  ): UrlTree {
    const tree = this.router.parseUrl(url);
    const queryParams: Params = { ...tree.queryParams };

    delete queryParams[TASK_COMPOSER_PARAM];
    delete queryParams[PROJECT_COMPOSER_PARAM];

    if (param && value) queryParams[param] = value;

    tree.queryParams = queryParams;

    return tree;
  }
}

function pathOf(url: string): string {
  return url.split(/[?#]/, 1)[0] ?? url;
}

function queryOf(url: string): string {
  const withoutFragment = url.split('#', 1)[0] ?? url;
  const queryStart = withoutFragment.indexOf('?');

  return queryStart === -1 ? '' : withoutFragment.slice(queryStart + 1);
}

function withActiveProjectDefault(
  defaults: TaskComposerPreset['defaults'],
  currentUrl: string
): TaskComposerPreset['defaults'] {
  if (defaults && Object.prototype.hasOwnProperty.call(defaults, 'projectId')) {
    return defaults;
  }

  const match = currentUrl.match(/^\/app\/tasks\/([^/?#]+)(?:[/?#]|$)/);

  if (!match?.[1]) {
    return defaults;
  }

  return {
    ...defaults,
    projectId: decodeURIComponent(match[1]),
  };
}
