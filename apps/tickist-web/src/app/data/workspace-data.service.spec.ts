import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SUPABASE_CLIENT } from '../config/supabase.provider';
import { SupabaseSessionService } from '../features/auth/supabase-session.service';
import {
  WorkspaceDataService,
  effectiveWorkspaceId,
} from './workspace-data.service';

const project = {
  id: 'shared',
  ownerId: 'owner',
  isInbox: false,
  workspaceId: 'owner-work',
  ancestorId: null,
};

describe('workspace assignment', () => {
  it('keeps the owner assignment independent from a member override', () => {
    const overrides = new Map([['shared', 'member-work']]);
    expect(
      effectiveWorkspaceId(project, 'owner', overrides, 'owner-private')
    ).toBe('owner-work');
    expect(
      effectiveWorkspaceId(project, 'member', overrides, 'member-private')
    ).toBe('member-work');
  });

  it('puts newly shared projects in the recipient private workspace', () => {
    expect(
      effectiveWorkspaceId(project, 'member', new Map(), 'member-private')
    ).toBe('member-private');
  });

  it('keeps Inbox outside workspace assignments', () => {
    expect(
      effectiveWorkspaceId(
        { ...project, isInbox: true },
        'owner',
        new Map(),
        'private'
      )
    ).toBeNull();
  });

  it('inherits a recipient assignment for a newly shared subproject', () => {
    const child = { ...project, id: 'child', ancestorId: project.id };
    const overrides = new Map([['shared', 'member-work']]);
    expect(
      effectiveWorkspaceId(child, 'member', overrides, 'member-private', [
        project,
      ])
    ).toBe('member-work');
  });
});

describe('workspace color theme', () => {
  const user = signal<{ id: string } | null>(null);
  const update = vi.fn();
  const insert = vi.fn();
  let loadRows: () => Promise<{ data: unknown; error: unknown }>;

  const rows = [
    { id: 'w', name: 'Work', kind: 'work', color_theme: 'ocean' },
    { id: 'p', name: 'Private', kind: 'private', color_theme: 'forest' },
  ];

  beforeEach(() => {
    localStorage.clear();
    user.set({ id: 'user-1' });
    update.mockReset().mockResolvedValue({ error: null });
    insert.mockReset().mockResolvedValue({ error: null });
    loadRows = async () => ({ data: rows, error: null });

    TestBed.configureTestingModule({
      providers: [
        { provide: SupabaseSessionService, useValue: { user } },
        {
          provide: SUPABASE_CLIENT,
          useValue: {
            from: (table: string) => ({
              select: () => ({
                eq: () =>
                  table === 'workspaces'
                    ? loadRows()
                    : Promise.resolve({ data: [], error: null }),
              }),
              update: (values: { color_theme: string }) => ({
                eq: () => update(values),
              }),
              insert,
            }),
          },
        },
      ],
    });
  });

  async function load(): Promise<WorkspaceDataService> {
    const service = TestBed.inject(WorkspaceDataService);
    TestBed.tick();
    await vi.waitFor(() => expect(service.list()).toHaveLength(2));
    TestBed.tick();

    return service;
  }

  it('follows the selected workspace and uses standard colors for All', async () => {
    const service = await load();
    expect(service.colorTheme()).toBeNull();
    service.select('w');
    expect(service.colorTheme()).toBe('ocean');
    service.select('p');
    expect(service.colorTheme()).toBe('forest');
    service.select(null);
    expect(service.colorTheme()).toBeNull();
  });

  it('shows the remembered theme of this account until workspaces load', async () => {
    const service = await load();
    service.select('w');
    TestBed.tick();

    loadRows = () => new Promise(() => undefined);
    user.set({ id: 'user-2' });
    TestBed.tick();
    expect(service.colorTheme()).toBeNull();

    user.set({ id: 'user-1' });
    TestBed.tick();
    expect(service.list()).toEqual([]);
    expect(service.colorTheme()).toBe('ocean');
  });

  it('saves a theme and restores the previous one when saving fails', async () => {
    const service = await load();
    service.select('w');
    expect(await service.setColorTheme('w', 'rose')).toBeNull();
    expect(update).toHaveBeenCalledWith({ color_theme: 'rose' });
    expect(service.colorTheme()).toBe('rose');

    update.mockResolvedValue({ error: { message: 'offline' } });
    const saving = service.setColorTheme('w', '#ff8800,#102030');
    expect(service.colorTheme()).toBe('#ff8800,#102030');
    expect(await saving).toBe('Could not save the color theme.');
    expect(service.colorTheme()).toBe('rose');
  });

  it('rejects an invalid theme and gives a new workspace an unused one', async () => {
    const service = await load();
    expect(await service.setColorTheme('w', 'url(x)')).not.toBeNull();
    expect(update).not.toHaveBeenCalled();

    await service.create('Side project');
    expect(insert).toHaveBeenCalledWith({
      owner_id: 'user-1',
      name: 'Side project',
      color_theme: 'sunset',
    });
  });
});
