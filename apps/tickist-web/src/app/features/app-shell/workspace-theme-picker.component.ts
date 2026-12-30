import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  linkedSignal,
  output,
} from '@angular/core';
import { ThemeService } from '../../core/ui/theme.service';
import {
  WORKSPACE_THEME_PRESETS,
  customTheme,
  customThemeColors,
  themeColors,
  themeSwatch,
  type ThemeColors,
} from '../../core/ui/workspace-theme';

@Component({
  selector: 'app-workspace-theme-picker',
  templateUrl: './workspace-theme-picker.component.html',
  styleUrl: './workspace-theme-picker.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class WorkspaceThemePickerComponent {
  private readonly isDark = inject(ThemeService).isDark;

  readonly workspaceId = input.required<string>();
  readonly workspaceName = input.required<string>();
  readonly theme = input.required<string>();
  readonly themeChange = output<string>();

  readonly isCustom = computed(() => customThemeColors(this.theme()) !== null);

  /** The custom colours, kept while a preset is tried out. */
  readonly customColors = linkedSignal<string, ThemeColors>({
    source: this.theme,
    computation: (theme, previous) =>
      customThemeColors(theme) ??
      (previous && customThemeColors(previous.source)) ??
      previous?.value ??
      themeColors(theme),
  });

  readonly presets = computed(() =>
    WORKSPACE_THEME_PRESETS.map((preset) => ({
      ...preset,
      swatch: themeSwatch(preset.key, this.isDark()),
      selected: !this.isCustom() && themeColors(this.theme()) === preset,
    }))
  );

  readonly customSwatch = computed(() =>
    themeSwatch(customTheme(this.customColors()), this.isDark())
  );

  selectCustom(): void {
    this.themeChange.emit(customTheme(this.customColors()));
  }

  /** Previews the colour in the swatch while the browser's picker is open. */
  previewColor(part: keyof ThemeColors, event: Event): void {
    if (!(event.target instanceof HTMLInputElement)) return;
    const { value } = event.target;

    this.customColors.update((colors) => ({ ...colors, [part]: value }));
  }

  saveColor(part: keyof ThemeColors, event: Event): void {
    this.previewColor(part, event);
    this.selectCustom();
  }
}
