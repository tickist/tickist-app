// Completed work for the email summaries: tasks marked done plus completed
// occurrences of recurring tasks, which stay open with their next date.

interface ProjectFields {
  id?: string;
  owner_id?: string;
  name: string | null;
}

export type ProjectRef = ProjectFields | ProjectFields[] | null;

export interface CompletedTaskRow {
  id: string;
  name: string;
  finish_date: string | null;
  when_complete: string | null;
  project: ProjectRef;
}

export interface OccurrenceCompletionRow {
  id: string;
  completed_at: string;
  task:
    | { name: string; owner_id?: string; project: ProjectRef }
    | { name: string; owner_id?: string; project: ProjectRef }[]
    | null;
}

const first = <T>(value: T | T[] | null): T | null =>
  Array.isArray(value) ? value[0] ?? null : value;

/**
 * The runner reads with the service role, so it applies the recipient's
 * current access itself: a project name is shown only for a project the
 * recipient owns or is an accepted member of, and a completed occurrence of
 * someone else's task only when its project is still accessible.
 */
export function restrictToRecipientAccess(
  tasks: CompletedTaskRow[],
  occurrences: OccurrenceCompletionRow[],
  recipientId: string,
  memberProjectIds: ReadonlySet<string>
): { tasks: CompletedTaskRow[]; occurrences: OccurrenceCompletionRow[] } {
  const canSee = (ref: ProjectRef): boolean => {
    const project = first(ref);
    return (
      project !== null &&
      (project.owner_id === recipientId ||
        (project.id !== undefined && memberProjectIds.has(project.id)))
    );
  };
  const visible = (ref: ProjectRef): ProjectRef => (canSee(ref) ? ref : null);

  return {
    tasks: tasks.map((task) => ({ ...task, project: visible(task.project) })),
    occurrences: occurrences.flatMap((row) => {
      const task = first(row.task);
      if (!task) return [];
      if (task.owner_id !== recipientId && !canSee(task.project)) return [];
      return [{ ...row, task: { ...task, project: visible(task.project) } }];
    }),
  };
}

/** Newest first; an occurrence whose task is gone is skipped. */
export function mergeCompletedRows(
  tasks: CompletedTaskRow[],
  occurrences: OccurrenceCompletionRow[]
): CompletedTaskRow[] {
  const fromOccurrences = occurrences.flatMap((row) => {
    const task = Array.isArray(row.task) ? row.task[0] : row.task;

    if (!task) return [];

    return [
      {
        id: row.id,
        name: task.name,
        finish_date: null,
        when_complete: row.completed_at,
        project: task.project,
      },
    ];
  });

  return [...tasks, ...fromOccurrences].sort((a, b) =>
    (b.when_complete ?? '').localeCompare(a.when_complete ?? '')
  );
}
