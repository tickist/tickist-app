/**
 * Workspace colour themes. A theme is stored as a preset key or as a custom
 * "#accent,#background" pair. Only hue and saturation come from the chosen
 * colours: lightness is fixed per surface and adjusted for text, so every
 * choice stays readable in the light and dark appearance.
 */

export interface ThemeColors {
  accent: string;
  background: string;
}

export interface WorkspaceThemePreset extends ThemeColors {
  key: string;
  label: string;
}

/** Tickist's standard colours, defined in styles.css; also used by All. */
export const DEFAULT_WORKSPACE_THEME = 'indigo';

export const WORKSPACE_THEME_PRESETS: readonly WorkspaceThemePreset[] = [
  {
    key: DEFAULT_WORKSPACE_THEME,
    label: 'Indigo',
    accent: '#5d61f0',
    background: '#1e293b',
  },
  { key: 'ocean', label: 'Ocean', accent: '#06b6d4', background: '#0e5a75' },
  { key: 'forest', label: 'Forest', accent: '#22b566', background: '#17603a' },
  { key: 'sunset', label: 'Sunset', accent: '#f4633a', background: '#7a2e17' },
  { key: 'plum', label: 'Plum', accent: '#a855f7', background: '#5b2391' },
  { key: 'honey', label: 'Honey', accent: '#f5a30b', background: '#6b4a0c' },
  { key: 'rose', label: 'Rose', accent: '#ec4899', background: '#7a1d4c' },
  {
    key: 'graphite',
    label: 'Graphite',
    accent: '#a1a1aa',
    background: '#52525b',
  },
];

const CUSTOM_THEME_PATTERN = /^(#[0-9a-f]{6}),(#[0-9a-f]{6})$/;

export function customThemeColors(theme: string): ThemeColors | null {
  const [, accent, background] = CUSTOM_THEME_PATTERN.exec(theme) ?? [];

  return accent && background ? { accent, background } : null;
}

export function customTheme({ accent, background }: ThemeColors): string {
  return `${accent},${background}`.toLowerCase();
}

export function isWorkspaceTheme(theme: string): boolean {
  return presetFor(theme) !== undefined || customThemeColors(theme) !== null;
}

/** The colours a theme starts from; unknown themes use the standard ones. */
export function themeColors(theme: string): ThemeColors {
  return (
    customThemeColors(theme) ?? presetFor(theme) ?? WORKSPACE_THEME_PRESETS[0]
  );
}

/** The first preset no workspace uses yet, so a new workspace stands out. */
export function unusedWorkspaceTheme(used: readonly string[]): string {
  const choices = WORKSPACE_THEME_PRESETS.slice(1).map((preset) => preset.key);

  return (
    choices.find((key) => !used.includes(key)) ??
    choices[used.length % choices.length]
  );
}

function presetFor(theme: string): WorkspaceThemePreset | undefined {
  return WORKSPACE_THEME_PRESETS.find((preset) => preset.key === theme);
}

/** Every CSS custom property a workspace theme may override. */
export type ThemeProperty =
  | '--b1'
  | '--b2'
  | '--b3'
  | '--p'
  | '--pc'
  | '--color-base-100'
  | '--color-base-200'
  | '--color-base-300'
  | '--color-primary'
  | '--color-primary-content'
  | '--color-accent'
  | '--color-accent-content'
  | '--tickist-primary-text'
  | '--tickist-navbar'
  | '--tickist-card';

export type ThemePalette = Record<ThemeProperty, string>;

/** Lightness and share of the background's saturation for one surface. */
type Tone = readonly [lightness: number, saturation: number];

interface Tones {
  base100: Tone;
  base200: Tone;
  base300: Tone;
  card: Tone;
  navbar: Tone;
}

const DARK_TONES: Tones = {
  base100: [0.215, 0.5],
  base200: [0.285, 0.6],
  base300: [0.14, 0.35],
  card: [0.25, 0.55],
  navbar: [0.36, 1],
};

const LIGHT_TONES: Tones = {
  base100: [0.965, 0.22],
  base200: [0.99, 0.06],
  base300: [0.94, 0.3],
  card: [1, 0],
  navbar: [0.89, 0.7],
};

const MAX_BACKGROUND_CHROMA = 0.1;

/** WCAG AA contrast for text. */
const TEXT_CONTRAST = 4.5;

/** Property values for a theme, or null for the standard colours. */
export function themePalette(
  theme: string,
  dark: boolean
): ThemePalette | null {
  if (theme === DEFAULT_WORKSPACE_THEME || !isWorkspaceTheme(theme))
    return null;

  const colors = themeColors(theme);
  const background = toOklch(parseHex(colors.background));
  const accent = toOklch(parseHex(colors.accent));
  const tones = dark ? DARK_TONES : LIGHT_TONES;

  const surface = ([lightness, saturation]: Tone): Rgb =>
    fromOklch({
      lightness,
      chroma: Math.min(background.chroma, MAX_BACKGROUND_CHROMA) * saturation,
      hue: background.hue,
    });

  const base100 = surface(tones.base100);
  const base200 = surface(tones.base200);
  const base300 = surface(tones.base300);
  const navbar = surface(tones.navbar);

  // Buttons stand out from every surface: mid-light on dark, and dark enough
  // for white text on light.
  const primary = dark
    ? fromOklch({
        ...accent,
        lightness: Math.min(Math.max(accent.lightness, 0.55), 0.82),
      })
    : withContrast(accent, WHITE, -1);

  const primaryContent =
    contrast(primary, WHITE) >= TEXT_CONTRAST ? WHITE : BLACK;

  // The navigation bar is the surface closest in lightness to this text.
  const primaryText = withContrast(accent, navbar, dark ? 1 : -1);

  return {
    '--b1': triplet(base100),
    '--b2': triplet(base200),
    '--b3': triplet(base300),
    '--p': triplet(primary),
    '--pc': triplet(primaryContent),
    '--color-base-100': hex(base100),
    '--color-base-200': hex(base200),
    '--color-base-300': hex(base300),
    '--color-primary': hex(primary),
    '--color-primary-content': hex(primaryContent),
    '--color-accent': hex(primary),
    '--color-accent-content': hex(primaryContent),
    '--tickist-primary-text': hex(primaryText),
    '--tickist-navbar': hex(navbar),
    '--tickist-card': hex(surface(tones.card)),
  };
}

/** A two-colour preview of a theme as it looks in the given appearance. */
export function themeSwatch(theme: string, dark: boolean): string {
  const palette = themePalette(theme, dark);
  const standard = WORKSPACE_THEME_PRESETS[0];

  const background =
    palette?.['--tickist-navbar'] ?? (dark ? standard.background : '#e2e8f0');

  const accent = palette?.['--color-primary'] ?? standard.accent;

  return `linear-gradient(135deg, ${background} 50%, ${accent} 50%)`;
}

/** Channels from 0 to 255. */
type Rgb = readonly [red: number, green: number, blue: number];

interface Oklch {
  lightness: number;
  chroma: number;
  hue: number;
}

const WHITE: Rgb = [255, 255, 255];

const BLACK: Rgb = [0, 0, 0];

function parseHex(value: string): Rgb {
  const channel = (start: number) =>
    Number.parseInt(value.slice(start, start + 2), 16);

  return [channel(1), channel(3), channel(5)];
}

function hex(color: Rgb): string {
  return `#${color
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('')}`;
}

function triplet(color: Rgb): string {
  return color.join(' ');
}

function toLinear(value: number): number {
  const channel = value / 255;

  return channel <= 0.04045
    ? channel / 12.92
    : ((channel + 0.055) / 1.055) ** 2.4;
}

function fromLinear(value: number): number {
  const channel =
    value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;

  return Math.round(channel * 255);
}

export function contrast(first: Rgb, second: Rgb): number {
  const luminance = ([red, green, blue]: Rgb) =>
    0.2126 * toLinear(red) + 0.7152 * toLinear(green) + 0.0722 * toLinear(blue);

  const [low, high] = [luminance(first), luminance(second)].sort(
    (a, b) => a - b
  );

  return (high + 0.05) / (low + 0.05);
}

/** Moves the lightness until the colour is readable against `against`. */
function withContrast(color: Oklch, against: Rgb, direction: 1 | -1): Rgb {
  let { lightness } = color;
  let result = fromOklch(color);

  while (
    contrast(result, against) < TEXT_CONTRAST &&
    (direction > 0 ? lightness < 1 : lightness > 0)
  ) {
    lightness = Math.min(Math.max(lightness + direction * 0.01, 0), 1);
    result = fromOklch({ ...color, lightness });
  }

  return result;
}

// Conversion constants: https://bottosson.github.io/posts/oklab/
function toOklch(color: Rgb): Oklch {
  const [red, green, blue] = [
    toLinear(color[0]),
    toLinear(color[1]),
    toLinear(color[2]),
  ];

  const l = Math.cbrt(
    0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue
  );

  const m = Math.cbrt(
    0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue
  );

  const s = Math.cbrt(
    0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue
  );

  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const b = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;

  return {
    lightness: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    chroma: Math.hypot(a, b),
    hue: Math.atan2(b, a),
  };
}

/** Converts to sRGB, reducing saturation until the colour can be shown. */
function fromOklch({ lightness, chroma, hue }: Oklch): Rgb {
  const linear = (saturation: number): Rgb => {
    const a = saturation * Math.cos(hue);
    const b = saturation * Math.sin(hue);
    const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;

    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
  };

  let saturation = chroma;
  let color = linear(saturation);

  while (
    saturation > 0 &&
    color.some((value) => value < -0.0005 || value > 1.0005)
  ) {
    saturation = Math.max(saturation - 0.004, 0);
    color = linear(saturation);
  }

  const channel = (value: number) =>
    fromLinear(Math.min(Math.max(value, 0), 1));

  return [channel(color[0]), channel(color[1]), channel(color[2])];
}
