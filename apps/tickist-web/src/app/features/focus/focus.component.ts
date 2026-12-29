import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { map } from 'rxjs';
import { ProjectDataService } from '../../data/project-data.service';
import { TaskDataService } from '../../data/task-data.service';
import {
  TimeTrackingService,
  formatClock,
  formatDuration,
} from '../../data/time-tracking.service';
import { AppViewStateService } from '../app-shell/app-view-state.service';
import { useWorkspaceTheme } from '../app-shell/workspace-theme-effect';
import { ToastService } from '../../core/ui/toast.service';
import { LinkifyPipe } from '../../core/text/linkify.pipe';

@Component({
  selector: 'app-focus',
  standalone: true,
  templateUrl: './focus.component.html',
  styleUrl: './focus.component.css',
  imports: [LinkifyPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FocusComponent {
  readonly timer = inject(TimeTrackingService);
  private readonly tasks = inject(TaskDataService);
  private readonly projects = inject(ProjectDataService);
  private readonly router = inject(Router);
  private readonly viewState = inject(AppViewStateService);
  private readonly toasts = inject(ToastService);
  readonly taskId = toSignal(
    inject(ActivatedRoute).paramMap.pipe(
      map((params) => params.get('taskId') ?? '')
    ),
    { initialValue: '' }
  );

  private readonly todaySecondsBefore = signal(0);
  readonly completing = signal(false);

  readonly task = computed(() =>
    this.tasks.list().find((item) => item.id === this.taskId())
  );
  readonly projectName = computed(() => {
    const projectId = this.task()?.projectId;

    return projectId
      ? this.projects.list().find((project) => project.id === projectId)
          ?.name ?? ''
      : '';
  });
  readonly isRunning = computed(() => this.timer.isRunningTask(this.taskId()));
  /** The focus session so far; a paused session keeps its time. */
  readonly sessionSeconds = computed(() =>
    this.isRunning()
      ? this.timer.sessionSeconds()
      : this.timer.pausedSecondsFor(this.taskId())
  );
  readonly clock = computed(() => formatClock(this.sessionSeconds()));
  readonly overLimit = computed(
    () => this.isRunning() && this.timer.limitReached()
  );
  readonly limitLabel = computed(() => {
    const limit = this.isRunning()
      ? this.timer.running()?.limitMinutes
      : this.timer.focusLimitMinutes();

    return limit ? `Limit ${limit} min` : 'No limit';
  });
  readonly progressPercent = computed(() => {
    const limit = this.timer.running()?.limitMinutes;

    if (!this.isRunning() || !limit) return null;

    return Math.min(
      100,
      Math.round((this.timer.sessionSeconds() / (limit * 60)) * 100)
    );
  });
  readonly todayLabel = computed(() =>
    formatDuration(
      this.todaySecondsBefore() +
        (this.isRunning() ? this.timer.elapsedSeconds() : 0)
    )
  );

  /**
   * All time recorded on the task (every person's closed entries, as on the
   * task card) plus the running entry, with the estimate when one is set.
   */
  readonly totalLabel = computed(() => {
    const task = this.task();

    const spentSeconds =
      (task?.spentMinutes ?? 0) * 60 +
      (this.isRunning() ? this.timer.elapsedSeconds() : 0);

    const spent = formatDuration(spentSeconds);
    const estimate = task?.estimateMinutes ?? 0;

    return estimate > 0
      ? `${spent} of ${formatDuration(estimate * 60)} estimated`
      : spent;
  });

  constructor() {
    useWorkspaceTheme();

    effect(() => {
      // Reload today's closed time whenever the task or timer state changes.
      this.taskId();
      this.isRunning();
      untracked(() => {
        void this.loadTodayBefore();
      });
    });
  }

  async pause(): Promise<void> {
    await this.timer.pause();
  }

  async resume(): Promise<void> {
    await this.timer.start(this.taskId());
  }

  /** Ends the session (running or paused) and returns to the task list. */
  async finish(): Promise<void> {
    if (this.isRunning()) {
      if (!(await this.timer.stop())) return;
    } else {
      this.timer.clearPausedSession(this.taskId());
    }

    await this.leave();
  }

  /** Stops the clock, marks the task done and returns to the task list. */
  async completeTask(): Promise<void> {
    const task = this.task();

    if (!task || task.isDone || this.completing()) return;

    this.completing.set(true);

    try {
      if (this.isRunning() && !(await this.timer.stop())) return;

      const updated = await this.tasks.updateTask({
        id: task.id,
        isDone: true,
      });

      if (!updated) {
        this.toasts.error('Failed to complete the task.');

        return;
      }

      this.toasts.success(
        task.repeatInterval > 0
          ? 'Task completed and rescheduled.'
          : 'Task marked done.'
      );
      await this.leave();
    } finally {
      this.completing.set(false);
    }
  }

  async leave(): Promise<void> {
    await this.router.navigateByUrl(
      this.viewState.lastNonSheetAppUrl() ?? '/app'
    );
  }

  /** Today's time on this task, excluding the running entry. */
  private async loadTodayBefore(): Promise<void> {
    const today = this.timer.todayKey();
    const rows = await this.timer.report(today);

    const mine = rows
      .filter((row) => row.taskId === this.taskId())
      .reduce((sum, row) => sum + row.mySeconds, 0);

    const running = this.isRunning() ? this.timer.elapsedSeconds() : 0;

    this.todaySecondsBefore.set(Math.max(0, mine - running));
  }
}
