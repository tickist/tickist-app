import { Location } from '@angular/common';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { Project } from '../../data/project-data.service';
import { Task } from '../../data/task-data.service';
import {
  ComposerModalService,
  composerRequestFromUrl,
} from './composer-modal.service';

@Component({ template: '' })
class BlankComponent {}

describe('ComposerModalService', () => {
  let service: ComposerModalService;
  let router: Router;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'app', component: BlankComponent },
          { path: 'app/tasks', component: BlankComponent },
          { path: 'app/tasks/:projectId', component: BlankComponent },
        ]),
      ],
    });
    service = TestBed.inject(ComposerModalService);
    router = TestBed.inject(Router);
    await router.navigateByUrl('/app');
  });

  it('opens the new-task dialog over the current view', async () => {
    await router.navigateByUrl('/app/tasks/project-123?due=2026-01-02');

    await service.openTaskModal();

    expect(router.url).toBe('/app/tasks/project-123?due=2026-01-02&task=new');
  });

  it('uses the active project when creating a task from its list', async () => {
    await router.navigateByUrl('/app/tasks/project-123');

    await service.openTaskModal();

    expect(service.taskDefaults()).toEqual({ projectId: 'project-123' });
  });

  it('keeps Inbox fallback outside a project list', async () => {
    await service.openTaskModal();

    expect(service.taskDefaults()).toBeUndefined();
    expect(service.taskDefaultsForUrl('/app/tasks/p-1?task=new')).toEqual({
      projectId: 'p-1',
    });
  });

  it('preserves an explicitly selected project', async () => {
    await router.navigateByUrl('/app/tasks/active-project');

    await service.openTaskModal({
      mode: 'create',
      defaults: { projectId: 'explicit-project' },
    });

    expect(service.taskDefaults()).toEqual({ projectId: 'explicit-project' });
  });

  it('opens edit dialogs by id', async () => {
    await service.openTaskModal({
      mode: 'edit',
      // SAFETY: opening an edit dialog reads only the id.
      task: { id: 'task-1' } as Task,
    });
    expect(router.url).toBe('/app?task=task-1');

    await service.close();
    await service.openProjectModal({
      mode: 'edit',
      // SAFETY: opening an edit dialog reads only the id.
      project: { id: 'project-1' } as Project,
    });
    expect(router.url).toBe('/app?project=project-1');
  });

  it('goes back in history when closing a dialog it opened', async () => {
    const location = TestBed.inject(Location);
    const back = vi.spyOn(location, 'back');

    await router.navigateByUrl('/app/tasks');
    await service.openProjectModal({ mode: 'create' });
    expect(router.url).toBe('/app/tasks?project=new');

    await service.close();

    expect(back).toHaveBeenCalledOnce();
  });

  it('replaces the URL when the dialog came from a link', async () => {
    const location = TestBed.inject(Location);
    const back = vi.spyOn(location, 'back');

    await router.navigateByUrl('/app/tasks?due=2026-01-02&task=task-9');

    await service.close();

    expect(back).not.toHaveBeenCalled();
    expect(router.url).toBe('/app/tasks?due=2026-01-02');
  });

  it('does nothing when no dialog is open', async () => {
    const navigateByUrl = vi.spyOn(router, 'navigateByUrl');

    await service.close();

    expect(navigateByUrl).not.toHaveBeenCalled();
  });
});

describe('composerRequestFromUrl', () => {
  it('reads the composer a URL asks for', () => {
    expect(composerRequestFromUrl('/app/tasks?task=new')).toEqual({
      kind: 'task',
      id: null,
    });
    expect(composerRequestFromUrl('/app?due=x&task=task-1#top')).toEqual({
      kind: 'task',
      id: 'task-1',
    });
    expect(composerRequestFromUrl('/app/tree?project=p-1')).toEqual({
      kind: 'project',
      id: 'p-1',
    });
  });

  it('ignores URLs without a composer or outside the app', () => {
    expect(composerRequestFromUrl('/app/tasks?due=2026-01-02')).toBeNull();
    expect(composerRequestFromUrl('/en/blog?task=new')).toBeNull();
  });
});
