import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { Router } from '@angular/router';

import { ModalDialogDirective } from '../../core/ui/modal-dialog.directive';
import { ProjectDataService } from '../../data/project-data.service';
import { TaskDataService } from '../../data/task-data.service';
import {
  ComposerModalService,
  ComposerRequest,
  ProjectComposerPreset,
  TaskComposerPreset,
} from './composer-modal.service';
import { ProjectComposerComponent } from './project-composer.component';
import { TaskComposerComponent } from './task-composer.component';

/**
 * Hosts the task or project composer in a native modal dialog over the
 * current view. Esc, the back gesture and a click on the backdrop ask the
 * composer to close, so an edited task is saved first.
 */
@Component({
  selector: 'app-composer-dialog',
  imports: [
    ModalDialogDirective,
    TaskComposerComponent,
    ProjectComposerComponent,
  ],
  templateUrl: './composer-dialog.component.html',
  styleUrl: './composer-dialog.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ComposerDialogComponent {
  readonly request = input.required<ComposerRequest>();

  private readonly router = inject(Router);
  private readonly tasks = inject(TaskDataService);
  private readonly projects = inject(ProjectDataService);
  private readonly modal = inject(ComposerModalService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly taskComposer = viewChild(TaskComposerComponent);
  private readonly typed = signal(false);
  private closedRequest: ComposerRequest | null = null;

  readonly label = computed(() => {
    const { kind, id } = this.request();

    return `${id ? 'Edit' : 'New'} ${kind}`;
  });

  readonly taskPreset = computed<TaskComposerPreset | null>(() => {
    const { kind, id } = this.request();

    if (kind !== 'task') return null;

    if (id) {
      const task = this.tasks.list().find((item) => item.id === id) ?? null;

      return task ? { mode: 'edit', task } : null;
    }

    return {
      mode: 'create',
      defaults:
        this.modal.taskDefaults() ??
        this.modal.taskDefaultsForUrl(this.router.url),
    };
  });

  readonly projectPreset = computed<ProjectComposerPreset | null>(() => {
    const { kind, id } = this.request();

    if (kind !== 'project') return null;

    if (id) {
      const project =
        this.projects.list().find((item) => item.id === id) ?? null;

      return project ? { mode: 'edit', project } : null;
    }

    return { mode: 'create', defaults: this.modal.projectDefaults() };
  });

  readonly missing = computed(
    () => !this.taskPreset() && !this.projectPreset()
  );

  // A link to a task opens before the lists have loaded; wait for them
  // instead of flashing "not found".
  readonly ready = computed(() => {
    if (!this.missing()) return true;

    return this.request().kind === 'task'
      ? !this.tasks.loadingSignal()
      : !this.projects.loadingSignal();
  });

  // An edited task saves itself, so a stray click on the backdrop loses
  // nothing. Forms with a Save button stop closing that way once typed in.
  readonly closedBy = computed(() => {
    const { kind, id } = this.request();
    const savesItself = kind === 'task' && id !== null;

    return savesItself || !this.typed() ? 'any' : 'closerequest';
  });

  constructor() {
    // A new task or project starts in its name field. An edited one keeps the
    // dialog's default focus, so a phone does not open its keyboard unasked.
    // The read phase runs after the directive has opened the dialog.
    afterNextRender({
      read: () => {
        if (this.request().id) return;

        this.host.nativeElement
          .querySelector<HTMLElement>('[data-initial-focus]')
          ?.focus();
      },
    });
  }

  markTyped(): void {
    this.typed.set(true);
  }

  onCancel(event: Event): void {
    // Nested dialogs (the project picker) handle their own close requests.
    if (event.target !== event.currentTarget) return;

    event.preventDefault();

    const taskComposer = this.taskComposer();

    if (taskComposer) {
      void taskComposer.requestClose();
    } else {
      this.close();
    }
  }

  close(): void {
    const request = this.request();

    // Esc pressed twice closes the dialog natively while the composer is
    // still saving; navigate away only once per opened composer.
    if (this.closedRequest === request) return;

    this.closedRequest = request;
    void this.modal.close();
  }
}
