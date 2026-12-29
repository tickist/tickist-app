import { DestroyRef, effect, inject } from '@angular/core';
import { ThemeService } from '../../core/ui/theme.service';
import { WorkspaceDataService } from '../../data/workspace-data.service';

/**
 * Colours the private app like the selected workspace while the calling
 * component is shown; public pages keep the standard colours.
 */
export function useWorkspaceTheme(): void {
  const theme = inject(ThemeService);
  const workspaces = inject(WorkspaceDataService);

  effect(() => theme.setWorkspaceTheme(workspaces.colorTheme()));
  inject(DestroyRef).onDestroy(() => theme.setWorkspaceTheme(null));
}
