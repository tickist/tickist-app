import assert from 'node:assert/strict';
import { describe, expect, it } from 'vitest';
import {
  WORKSPACE_THEME_PRESETS,
  contrast,
  customTheme,
  customThemeColors,
  isWorkspaceTheme,
  themePalette,
  unusedWorkspaceTheme,
  type ThemeProperty,
} from './workspace-theme';

const extremes = [
  '#ffffff',
  '#000000',
  '#ffff00',
  '#0000ff',
  '#ff0000',
  '#00ff00',
  '#808080',
];

const customThemes = extremes.flatMap((accent) =>
  extremes.map((background) => customTheme({ accent, background }))
);

const themes = [
  ...WORKSPACE_THEME_PRESETS.slice(1).map((preset) => preset.key),
  ...customThemes,
];

function rgb(value: string): [number, number, number] {
  const channels = value.startsWith('#')
    ? [1, 3, 5].map((start) =>
        Number.parseInt(value.slice(start, start + 2), 16)
      )
    : value.split(' ').map(Number);

  const [red, green, blue] = channels;

  return [red, green, blue];
}

describe('workspace themes', () => {
  it.each([true, false])('keeps text readable (dark: %s)', (dark) => {
    const content = rgb(dark ? '#f8fafc' : '#0f172a');
    const muted = rgb(dark ? '148 163 184' : '71 85 105');

    for (const theme of themes) {
      const palette = themePalette(theme, dark);
      assert(palette);

      const ratio = (text: ThemeProperty, surface: ThemeProperty) =>
        contrast(rgb(palette[text]), rgb(palette[surface]));

      expect(ratio('--pc', '--p'), theme).toBeGreaterThanOrEqual(4.5);

      const surfaces = ['--b1', '--b2', '--b3', '--tickist-card'] as const;

      for (const surface of [...surfaces, '--tickist-navbar'] as const) {
        expect(
          ratio('--tickist-primary-text', surface),
          `${theme} ${surface}`
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrast(content, rgb(palette[surface])),
          `${theme} ${surface}`
        ).toBeGreaterThanOrEqual(7);
      }

      for (const surface of surfaces)
        expect(
          contrast(muted, rgb(palette[surface])),
          `${theme} ${surface}`
        ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('gives every preset its own navigation bar and accent', () => {
    for (const dark of [true, false]) {
      const palettes = WORKSPACE_THEME_PRESETS.slice(1).map((preset) =>
        themePalette(preset.key, dark)
      );

      for (const property of ['--tickist-navbar', '--color-primary'] as const)
        expect(
          new Set(palettes.map((palette) => palette?.[property])).size
        ).toBe(palettes.length);
    }
  });

  it('uses the standard colors for the default and unknown themes', () => {
    for (const theme of ['indigo', 'future', '', '#ff0000', 'url(x),#000000'])
      expect(themePalette(theme, true)).toBeNull();
  });

  it('reads and writes custom colors', () => {
    const theme = customTheme({ accent: '#FF8800', background: '#102030' });
    expect(theme).toBe('#ff8800,#102030');
    expect(isWorkspaceTheme(theme)).toBe(true);
    expect(customThemeColors(theme)).toEqual({
      accent: '#ff8800',
      background: '#102030',
    });
  });

  it('suggests an unused preset for a new workspace', () => {
    expect(unusedWorkspaceTheme(['ocean', 'forest'])).toBe('sunset');

    const all = WORKSPACE_THEME_PRESETS.map((preset) => preset.key);
    expect(all).toContain(unusedWorkspaceTheme(all));
  });
});
