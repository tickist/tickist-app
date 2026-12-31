import { Component, forwardRef, input, output, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fixtureHost, requiredElement } from '../../../testing/dom';
import { Project, ProjectDataService } from '../../data/project-data.service';
import { Task, TaskDataService } from '../../data/task-data.service';
import { ComposerDialogComponent } from './composer-dialog.component';
import {
  ComposerModalService,
  ComposerRequest,
  ProjectComposerPreset,
  TaskComposerPreset,
} from './composer-modal.service';
import { ProjectComposerComponent } from './project-composer.component';
import { TaskComposerComponent } from './task-composer.component';

const requestClose = vi.fn(async () => undefined);

@Component({
  selector: 'app-task-composer',
  template: '<input data-initial-focus />',
  providers: [
    {
      provide: TaskComposerComponent,
      useExisting: forwardRef(() => TaskComposerStubComponent),
    },
  ],
})
class TaskComposerStubComponent {
  readonly preset = input<TaskComposerPreset | null>(null);
  readonly dismiss = output<void>();
  readonly created = output<void>();
  readonly requestClose = requestClose;
}

@Component({ selector: 'app-project-composer', template: '<input />' })
class ProjectComposerStubComponent {
  readonly preset = input<ProjectComposerPreset | null>(null);
  readonly dismiss = output<void>();
  readonly created = output<void>();
}

// SAFETY: the dialog reads only the id of tasks and projects.
const task = { id: 'task-1', name: 'Fix the car' } as Task;

// SAFETY: the dialog reads only the id of tasks and projects.
const project = { id: 'project-1', name: 'Garage' } as Project;

describe('ComposerDialogComponent', () => {
  let fixture: ComponentFixture<ComposerDialogComponent>;
  const tasks = signal<Task[]>([]);
  const projects = signal<Project[]>([]);
  const tasksLoading = signal(false);
  const close = vi.fn(async () => undefined);

  function taskComposer(): TaskComposerStubComponent {
    return fixture.debugElement
      .query(By.directive(TaskComposerStubComponent))
      .injector.get(TaskComposerStubComponent);
  }

  function render(request: ComposerRequest): HTMLDialogElement {
    fixture = TestBed.createComponent(ComposerDialogComponent);
    fixture.componentRef.setInput('request', request);
    fixture.detectChanges();

    return requiredElement(fixtureHost(fixture), 'dialog', HTMLDialogElement);
  }

  afterEach(() => {
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
  });

  beforeEach(async () => {
    // jsdom does not implement modal dialogs; emulate the open state only.
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.setAttribute('open', '');
      },
    });
    tasks.set([task]);
    projects.set([project]);
    tasksLoading.set(false);
    close.mockClear();
    requestClose.mockClear();

    await TestBed.configureTestingModule({
      imports: [ComposerDialogComponent],
      providers: [
        provideRouter([]),
        {
          provide: TaskDataService,
          useValue: { list: tasks, loadingSignal: tasksLoading },
        },
        {
          provide: ProjectDataService,
          useValue: { list: projects, loadingSignal: signal(false) },
        },
        {
          provide: ComposerModalService,
          useValue: {
            close,
            taskDefaults: signal({ projectId: 'project-1' }),
            projectDefaults: signal(undefined),
            taskDefaultsForUrl: () => undefined,
          },
        },
      ],
    })
      .overrideComponent(ComposerDialogComponent, {
        remove: {
          imports: [TaskComposerComponent, ProjectComposerComponent],
        },
        add: {
          imports: [TaskComposerStubComponent, ProjectComposerStubComponent],
        },
      })
      .compileComponents();
  });

  it('names the dialog after what it edits', () => {
    expect(render({ kind: 'task', id: 'task-1' }).ariaLabel).toBe('Edit task');
    expect(render({ kind: 'project', id: null }).ariaLabel).toBe('New project');
  });

  it('passes the edited task and the create defaults to the composer', () => {
    render({ kind: 'task', id: 'task-1' });

    expect(taskComposer().preset()).toEqual({ mode: 'edit', task });

    render({ kind: 'task', id: null });

    expect(taskComposer().preset()).toEqual({
      mode: 'create',
      defaults: { projectId: 'project-1' },
    });
  });

  it('starts a new task in its name field, but not an edited one', async () => {
    const creating = render({ kind: 'task', id: null });

    await fixture.whenStable();
    expect(document.activeElement).toBe(creating.querySelector('input'));

    const editing = render({ kind: 'task', id: 'task-1' });

    await fixture.whenStable();
    expect(document.activeElement).not.toBe(editing.querySelector('input'));
  });

  it('offers a way out when the task no longer exists', () => {
    const dialog = render({ kind: 'task', id: 'missing' });

    expect(dialog.textContent).toContain('Task not found.');

    requiredElement(dialog, 'button', HTMLButtonElement).click();

    expect(close).toHaveBeenCalledOnce();
  });

  it('waits for the task list before opening a linked task', () => {
    tasks.set([]);
    tasksLoading.set(true);

    const dialog = render({ kind: 'task', id: 'task-1' });

    expect(dialog.open).toBe(false);

    tasks.set([task]);
    tasksLoading.set(false);
    fixture.detectChanges();

    expect(dialog.open).toBe(true);
    expect(dialog.textContent).not.toContain('not found');
  });

  it('lets the task composer save before a requested close', () => {
    const dialog = render({ kind: 'task', id: 'task-1' });
    const cancel = new Event('cancel', { cancelable: true });

    dialog.dispatchEvent(cancel);

    expect(cancel.defaultPrevented).toBe(true);
    expect(requestClose).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
  });

  it('closes once, however many close signals arrive', () => {
    const dialog = render({ kind: 'project', id: 'project-1' });

    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    dialog.dispatchEvent(new Event('close'));

    expect(close).toHaveBeenCalledOnce();
  });

  it('stops closing on a backdrop click once a form with Save is typed in', () => {
    const dialog = render({ kind: 'task', id: null });

    expect(dialog.getAttribute('closedby')).toBe('any');

    requiredElement(dialog, 'input', HTMLInputElement).dispatchEvent(
      new Event('input', { bubbles: true })
    );
    fixture.detectChanges();

    expect(dialog.getAttribute('closedby')).toBe('closerequest');
  });

  it('keeps backdrop dismissal for an edited task, which saves itself', () => {
    const dialog = render({ kind: 'task', id: 'task-1' });

    requiredElement(dialog, 'input', HTMLInputElement).dispatchEvent(
      new Event('input', { bubbles: true })
    );
    fixture.detectChanges();

    expect(dialog.getAttribute('closedby')).toBe('any');
  });
});
