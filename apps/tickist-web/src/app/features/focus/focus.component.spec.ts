import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { fixtureHost, requiredElement } from '../../../testing/dom';
import { ToastService } from '../../core/ui/toast.service';
import { ProjectDataService } from '../../data/project-data.service';
import { WorkspaceDataService } from '../../data/workspace-data.service';
import { TaskDataService } from '../../data/task-data.service';
import { TimeTrackingService } from '../../data/time-tracking.service';
import { AppViewStateService } from '../app-shell/app-view-state.service';
import { FocusComponent } from './focus.component';

function setup(
  options: {
    running?: boolean;
    repeatInterval?: number;
    ok?: boolean;
    spentMinutes?: number | null;
    estimateMinutes?: number | null;
    pausedSeconds?: number;
    description?: string;
  } = {}
) {
  const running = signal(options.running ?? true);

  const task = {
    id: 'task-1',
    name: 'Write the report',
    description: options.description ?? '',
    projectId: null,
    isDone: false,
    repeatInterval: options.repeatInterval ?? 0,
    spentMinutes: options.spentMinutes ?? null,
    estimateMinutes: options.estimateMinutes ?? null,
  };

  const timer = {
    busy: signal(false),
    running: signal(null),
    elapsedSeconds: signal(120),
    // The running entry (2 min) plus 3 min from before a pause.
    sessionSeconds: signal(300),
    pausedSecondsFor: () => options.pausedSeconds ?? 0,
    clearPausedSession: vi.fn(),
    limitReached: signal(false),
    focusLimitMinutes: signal(50),
    isRunningTask: () => running(),
    stop: vi.fn(async () => {
      running.set(false);

      return true;
    }),
    pause: vi.fn(async () => {
      running.set(false);

      return true;
    }),
    start: vi.fn(async () => true),
    todayKey: () => '2026-11-16',
    report: vi.fn(async () => []),
  };

  const tasks = {
    list: signal([task]),
    updateTask: vi.fn(async () =>
      options.ok === false ? null : { ...task, isDone: true }
    ),
  };

  const toasts = { success: vi.fn(), error: vi.fn() };
  const router = { navigateByUrl: vi.fn(async () => true) };

  TestBed.configureTestingModule({
    imports: [FocusComponent],
    providers: [
      { provide: TimeTrackingService, useValue: timer },
      { provide: TaskDataService, useValue: tasks },
      {
        provide: WorkspaceDataService,
        useValue: { colorTheme: signal(null) },
      },
      { provide: ProjectDataService, useValue: { list: signal([]) } },
      { provide: ToastService, useValue: toasts },
      { provide: Router, useValue: router },
      {
        provide: AppViewStateService,
        useValue: { lastNonSheetAppUrl: () => '/app/tasks' },
      },
      {
        provide: ActivatedRoute,
        useValue: { paramMap: of(convertToParamMap({ taskId: 'task-1' })) },
      },
    ],
  });

  const fixture = TestBed.createComponent(FocusComponent);

  fixture.detectChanges();

  return { fixture, timer, tasks, toasts, router };
}

describe('FocusComponent', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
  });

  it('explains each action with a tooltip', () => {
    const { fixture } = setup();
    const host = fixtureHost(fixture);

    for (const id of ['focus-pause', 'focus-complete', 'focus-stop']) {
      expect(
        requiredElement(host, `[data-testid="${id}"]`, HTMLButtonElement).title
      ).not.toBe('');
    }
  });

  function text(
    fixture: ReturnType<typeof setup>['fixture'],
    id: string
  ): string {
    return (
      requiredElement(
        fixtureHost(fixture),
        `[data-testid="${id}"]`,
        HTMLElement
      ).textContent?.trim() ?? ''
    );
  }

  it('shows the description quietly, with links, only when there is one', () => {
    const empty = setup();

    expect(
      fixtureHost(empty.fixture).querySelector(
        '[data-testid="focus-description"]'
      )
    ).toBeNull();

    TestBed.resetTestingModule();

    const { fixture } = setup({
      description: 'Agenda in https://example.com/notes',
    });

    const description = requiredElement(
      fixtureHost(fixture),
      '[data-testid="focus-description"]',
      HTMLElement
    );

    expect(description.textContent).toContain('Agenda in');
    expect(description.querySelector('a')?.href).toBe(
      'https://example.com/notes'
    );
  });

  it('counts the whole session on the clock', () => {
    const { fixture } = setup();

    expect(text(fixture, 'focus-clock')).toBe('05:00');
  });

  it('pauses without ending the session and keeps the clock', async () => {
    const { fixture, timer } = setup({ pausedSeconds: 300 });

    requiredElement(
      fixtureHost(fixture),
      '[data-testid="focus-pause"]',
      HTMLButtonElement
    ).click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(timer.pause).toHaveBeenCalled();
    expect(timer.stop).not.toHaveBeenCalled();
    expect(text(fixture, 'focus-status')).toBe('Paused');
    expect(text(fixture, 'focus-clock')).toBe('05:00');
  });

  it('ends a paused session with Stop and leave', async () => {
    const { fixture, timer, router } = setup({
      running: false,
      pausedSeconds: 300,
    });

    expect(text(fixture, 'focus-stop')).toBe('Stop and leave');

    await fixture.componentInstance.finish();

    expect(timer.stop).not.toHaveBeenCalled();
    expect(timer.clearPausedSession).toHaveBeenCalledWith('task-1');
    expect(router.navigateByUrl).toHaveBeenCalledWith('/app/tasks');
  });

  it('shows the total time on the task, including the running clock', () => {
    const { fixture } = setup({ spentMinutes: 58, estimateMinutes: 120 });

    // 58 recorded minutes plus 2 running minutes.
    expect(
      requiredElement(
        fixtureHost(fixture),
        '[data-testid="focus-total"]',
        HTMLElement
      ).textContent
    ).toContain('Total on this task: 1 h of 2 h estimated');
  });

  it('shows the recorded total without an estimate while paused', () => {
    const { fixture } = setup({ running: false, spentMinutes: 75 });

    expect(
      requiredElement(
        fixtureHost(fixture),
        '[data-testid="focus-total"]',
        HTMLElement
      ).textContent?.trim()
    ).toBe('Total on this task: 1 h 15 min');
  });

  it('stops the clock, marks the task done and goes back', async () => {
    const { fixture, timer, tasks, toasts, router } = setup();

    requiredElement(
      fixtureHost(fixture),
      '[data-testid="focus-complete"]',
      HTMLButtonElement
    ).click();
    await fixture.whenStable();

    expect(timer.stop).toHaveBeenCalled();
    expect(tasks.updateTask).toHaveBeenCalledWith({
      id: 'task-1',
      isDone: true,
    });
    expect(toasts.success).toHaveBeenCalledWith('Task marked done.');
    expect(router.navigateByUrl).toHaveBeenCalledWith('/app/tasks');
    expect(timer.stop.mock.invocationCallOrder[0]).toBeLessThan(
      tasks.updateTask.mock.invocationCallOrder[0] ?? 0
    );
  });

  it('completes a paused task without stopping a timer', async () => {
    const { fixture, timer, tasks } = setup({ running: false });

    await fixture.componentInstance.completeTask();

    expect(timer.stop).not.toHaveBeenCalled();
    expect(tasks.updateTask).toHaveBeenCalled();
  });

  it('reports a rescheduled recurring task', async () => {
    const { fixture, toasts } = setup({ repeatInterval: 7 });

    await fixture.componentInstance.completeTask();

    expect(toasts.success).toHaveBeenCalledWith(
      'Task completed and rescheduled.'
    );
  });

  it('stays on the screen when completing fails', async () => {
    const { fixture, toasts, router } = setup({ ok: false });

    await fixture.componentInstance.completeTask();

    expect(toasts.error).toHaveBeenCalledWith('Failed to complete the task.');
    expect(router.navigateByUrl).not.toHaveBeenCalled();
    expect(fixture.componentInstance.completing()).toBe(false);
  });

  it('does not complete the task when the timer cannot be stopped', async () => {
    const { fixture, timer, tasks } = setup();

    timer.stop.mockResolvedValueOnce(false);
    await fixture.componentInstance.completeTask();

    expect(tasks.updateTask).not.toHaveBeenCalled();
  });
});
