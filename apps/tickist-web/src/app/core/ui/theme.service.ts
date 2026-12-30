import { DOCUMENT, isPlatformBrowser } from '@angular/common';
import {
  Injectable,
  PLATFORM_ID,
  computed,
  inject,
  signal,
} from '@angular/core';

import {
  DEFAULT_WORKSPACE_THEME,
  themePalette,
  type ThemeProperty,
} from './workspace-theme';

export type ThemeName = 'tickist' | 'tickist-light';

export const THEME_STORAGE_KEY = 'tickist.theme';

@Injectable({ providedIn: 'root' })
export class ThemeService {
  private readonly document = inject(DOCUMENT);
  private readonly platformId = inject(PLATFORM_ID);
  private readonly themeSignal = signal<ThemeName>(this.resolveInitialTheme());

  private workspaceTheme: string | null = null;
  private appliedProperties: ThemeProperty[] = [];
  private standardMetaColor: string | null = null;

  readonly theme = this.themeSignal.asReadonly();
  readonly isDark = computed(() => this.themeSignal() === 'tickist');

  constructor() {
    this.applyTheme(this.themeSignal(), false);
  }

  toggleTheme(): void {
    this.setTheme(this.isDark() ? 'tickist-light' : 'tickist');
  }

  setTheme(theme: ThemeName, persist = true): void {
    this.applyTheme(theme, persist);
    this.themeSignal.set(theme);
  }

  /** Colours the app for a workspace; null restores the standard colours. */
  setWorkspaceTheme(theme: string | null): void {
    this.workspaceTheme = theme;
    this.applyPalette(this.themeSignal());
  }

  private resolveInitialTheme(): ThemeName {
    const currentTheme =
      this.document.documentElement.getAttribute('data-theme');

    if (isThemeName(currentTheme)) {
      return currentTheme;
    }

    if (!isPlatformBrowser(this.platformId)) {
      return 'tickist';
    }

    const storedTheme = this.safeGetStoredTheme();

    if (storedTheme) {
      return storedTheme;
    }

    const prefersDark =
      typeof window.matchMedia !== 'undefined' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches;

    return prefersDark ? 'tickist' : 'tickist-light';
  }

  private applyTheme(theme: ThemeName, persist: boolean): void {
    const colorScheme = theme === 'tickist' ? 'dark' : 'light';
    const root = this.document.documentElement;

    root.setAttribute('data-theme', theme);
    root.style.colorScheme = colorScheme;

    this.document.body?.setAttribute('data-theme', theme);

    if (this.document.body) {
      this.document.body.style.colorScheme = colorScheme;
    }

    this.applyPalette(theme);

    if (persist && isPlatformBrowser(this.platformId)) {
      try {
        localStorage.setItem(THEME_STORAGE_KEY, theme);
      } catch {
        // Ignore storage errors in private mode / blocked storage.
      }
    }
  }

  private applyPalette(theme: ThemeName): void {
    const palette = themePalette(
      this.workspaceTheme ?? DEFAULT_WORKSPACE_THEME,
      theme === 'tickist'
    );

    // Both elements carry data-theme, which sets the standard properties.
    const targets = [this.document.documentElement, this.document.body];

    for (const property of this.appliedProperties) {
      for (const target of targets) target?.style.removeProperty(property);
    }

    this.appliedProperties = [];

    if (palette) {
      // SAFETY: ThemePalette is built with exactly the ThemeProperty keys.
      this.appliedProperties = Object.keys(palette) as ThemeProperty[];

      for (const property of this.appliedProperties) {
        for (const target of targets)
          target?.style.setProperty(property, palette[property]);
      }
    }

    // Colours the browser or installed-app title bar like the navigation bar.
    const meta = this.document.querySelector('meta[name="theme-color"]');

    if (!meta) return;
    this.standardMetaColor ??= meta.getAttribute('content') ?? '';
    meta.setAttribute(
      'content',
      palette?.['--tickist-navbar'] ?? this.standardMetaColor
    );
  }

  private safeGetStoredTheme(): ThemeName | null {
    try {
      const storedTheme = localStorage.getItem(THEME_STORAGE_KEY);

      return isThemeName(storedTheme) ? storedTheme : null;
    } catch {
      return null;
    }
  }
}

function isThemeName(value: string | null): value is ThemeName {
  return value === 'tickist' || value === 'tickist-light';
}
