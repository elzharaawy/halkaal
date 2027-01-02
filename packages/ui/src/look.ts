import { tokens, type ColorToken, type ThemeName } from './tokens';

/**
 * How HQ can look (its Template Customizer). Every colour of it is here, in a light and a dark version; `look.css` is this
 * file written as CSS variables (`lookCss()`, kept in step by a test) and only HQ loads it, so the other apps stay as they
 * are. `look.test.ts` holds each combination to 4.5:1. Success, warning, danger and info are the design's in every look.
 */

type Accent = Record<'primary' | 'primarySoft' | 'onPrimary', string>;
type Colors = Record<ColorToken, string>;

export const THEME_COLORS = {
  teal: {
    label: 'Teal',
    light: { primary: '#0F766E', primarySoft: '#CCFBF1', onPrimary: '#FFFFFF' },
    // The soft one is a little darker than the design's: its own text was 3.8:1 on it.
    dark: { primary: '#14B8A6', primarySoft: '#103F3B', onPrimary: '#04201D' },
  },
  red: {
    label: 'Red',
    light: { primary: '#B91C1C', primarySoft: '#FEE2E2', onPrimary: '#FFFFFF' },
    dark: { primary: '#F87171', primarySoft: '#5A1616', onPrimary: '#2A0606' },
  },
  green: {
    label: 'Green',
    light: { primary: '#15803D', primarySoft: '#DCFCE7', onPrimary: '#FFFFFF' },
    dark: { primary: '#4ADE80', primarySoft: '#0F3D22', onPrimary: '#052E16' },
  },
  blue: {
    label: 'Blue',
    light: { primary: '#2563EB', primarySoft: '#EAF1FF', onPrimary: '#FFFFFF' },
    dark: { primary: '#60A5FA', primarySoft: '#1B3463', onPrimary: '#071A3A' },
  },
  violet: {
    label: 'Violet',
    light: { primary: '#7C3AED', primarySoft: '#EDE9FE', onPrimary: '#FFFFFF' },
    dark: { primary: '#A78BFA', primarySoft: '#37225F', onPrimary: '#170B33' },
  },
  amber: {
    label: 'Amber',
    light: { primary: '#B45309', primarySoft: '#FEF3C7', onPrimary: '#FFFFFF' },
    dark: { primary: '#F59E0B', primarySoft: '#4F2C0A', onPrimary: '#231302' },
  },
  rose: {
    label: 'Rose',
    light: { primary: '#BE123C', primarySoft: '#FFE4E6', onPrimary: '#FFFFFF' },
    dark: { primary: '#FB7185', primarySoft: '#5C1428', onPrimary: '#2D0510' },
  },
  indigo: {
    label: 'Indigo',
    light: { primary: '#4F46E5', primarySoft: '#E0E7FF', onPrimary: '#FFFFFF' },
    dark: { primary: '#8B95F9', primarySoft: '#29276B', onPrimary: '#0D0B30' },
  },
  ocean: {
    label: 'Ocean',
    light: { primary: '#0369A1', primarySoft: '#E0F2FE', onPrimary: '#FFFFFF' },
    dark: { primary: '#38BDF8', primarySoft: '#0A3850', onPrimary: '#041C2C' },
  },
} satisfies Record<string, { label: string } & Record<ThemeName, Accent>>;
export type ThemeColor = keyof typeof THEME_COLORS;
/** The ones in the row; the pencil opens the others. */
export const MAIN_THEME_COLORS = ['teal', 'red', 'green', 'blue', 'violet', 'amber'] as const;
export const MORE_THEME_COLORS = ['rose', 'indigo', 'ocean'] as const;

/** So near to danger's red that a filled "Delete" would look like any other button: it is outlined instead. */
export const REDDISH_COLORS: readonly ThemeColor[] = ['red', 'rose'];

/** What a sidebar of its own colour is made of; its accent is black or white, so it goes with every theme colour. */
type ShellColors = Record<
  'surface' | 'muted' | 'primarySoft' | 'border' | 'text' | 'textMuted' | 'primary' | 'onPrimary',
  string
>;
const shell = (
  surface: string,
  muted: string,
  primarySoft: string,
  border: string,
  text: string,
  textMuted: string,
  primary = '#FFFFFF',
  onPrimary = surface,
): ShellColors => ({
  surface,
  muted,
  primarySoft,
  border,
  text,
  textMuted,
  primary,
  onPrimary,
});

/** Sidebar > Custom. `tone`: whose status colours are read on it, the light or the dark theme's. */
export const SIDEBAR_PRESETS = {
  blue: {
    label: 'Blue',
    light: shell('#0062FF', '#0053D9', '#0046B8', '#3D87FF', '#FFFFFF', '#F0F5FF'),
    dark: shell('#0A3F94', '#0C4BB0', '#0E57CC', '#1E5BBE', '#FFFFFF', '#D3E2FB'),
    tone: { light: 'dark', dark: 'dark' },
  },
  slate: {
    label: 'Slate',
    light: shell('#1F2937', '#2B3748', '#3B4859', '#3B4859', '#F8FAFC', '#B4BFCE'),
    dark: shell('#18202C', '#232E3E', '#334155', '#2F3B4C', '#F1F5F9', '#A9B5C6'),
    tone: { light: 'dark', dark: 'dark' },
  },
  teal: {
    label: 'Teal',
    light: shell('#0E766E', '#0B645D', '#09534D', '#37938C', '#FFFFFF', '#E6FAF7'),
    dark: shell('#0A4F4A', '#0C5D57', '#0E6B64', '#1A6E67', '#FFFFFF', '#BFE5E0'),
    tone: { light: 'dark', dark: 'dark' },
  },
  plum: {
    label: 'Plum',
    light: shell('#5B21B6', '#4F1BA0', '#421687', '#7A47C7', '#FFFFFF', '#E0D7FB'),
    dark: shell('#3A1674', '#46208A', '#53299F', '#57349A', '#F5F3FF', '#CFC2F2'),
    tone: { light: 'dark', dark: 'dark' },
  },
  rose: {
    label: 'Rose',
    light: shell('#9F1239', '#8A0F31', '#740C29', '#B94361', '#FFFFFF', '#FBD5DD'),
    dark: shell('#650C25', '#780F2D', '#8A1235', '#8A2A44', '#FFF1F2', '#F2BFCA'),
    tone: { light: 'dark', dark: 'dark' },
  },
  mist: {
    label: 'Mist',
    light: shell(
      '#E2E8F0',
      '#D5DDE8',
      '#C5D0DE',
      '#CBD5E1',
      '#0F172A',
      '#46546A',
      '#0F172A',
      '#FFFFFF',
    ),
    dark: shell('#33415A', '#3E4D68', '#4A5A78', '#4A5A78', '#F8FAFC', '#D0DAE8'),
    tone: { light: 'light', dark: 'dark' },
  },
} satisfies Record<
  string,
  { label: string; tone: Record<ThemeName, ThemeName> } & Record<ThemeName, ShellColors>
>;
export type SidebarPreset = keyof typeof SIDEBAR_PRESETS;

/** The dark sidebar and top bar, with the theme colour's dark version. Darker than the page in the dark theme too. */
const DARK_SHELL: Record<ThemeName, Pick<Colors, 'background' | 'surface' | 'muted' | 'border'>> = {
  light: { background: '#0B1220', surface: '#0F172A', muted: '#1E293B', border: '#334155' },
  dark: { background: '#0B0F14', surface: '#05080C', muted: '#141B26', border: '#1F2937' },
};

export const FONTS = {
  inter: { label: 'Inter', family: tokens.font.sans },
  poppins: { label: 'Poppins', family: '"Poppins", system-ui, sans-serif' },
  roboto: { label: 'Roboto', family: '"Roboto Variable", system-ui, sans-serif' },
  nunito: { label: 'Nunito', family: '"Nunito Variable", system-ui, sans-serif' },
  'open-sans': { label: 'Open Sans', family: '"Open Sans Variable", system-ui, sans-serif' },
  lato: { label: 'Lato', family: '"Lato", system-ui, sans-serif' },
  'dm-sans': { label: 'DM Sans', family: '"DM Sans Variable", system-ui, sans-serif' },
  'source-serif': {
    label: 'Source Serif 4',
    family: '"Source Serif 4 Variable", Georgia, serif',
  },
  system: { label: 'System Default', family: tokens.font.sans },
} as const;
export type FontChoice = keyof typeof FONTS;

const { sm, md, lg, xl } = tokens.radius;
export const RADII = {
  sharp: { sm: '2px', md: '2px', lg: '3px', xl: '4px' },
  medium: { sm, md, lg, xl },
  rounded: { sm: '10px', md: '12px', lg: '16px', xl: '20px' },
} as const;
export type RadiusChoice = keyof typeof RADII;

/**
 * Small grey text a little darker than the design's in the light theme: that one was 4.3:1 on a grey track (`muted`) and
 * less on a chosen row in some theme colours. It is HQ's alone, whatever the theme colour.
 */
const TEXT_MUTED: Record<ThemeName, string> = {
  light: '#5A687D',
  dark: tokens.color.dark.textMuted,
};

/** The colours of the page in a look. */
export const pageColors = (mode: ThemeName, color: ThemeColor): Colors => ({
  ...tokens.color[mode],
  textMuted: TEXT_MUTED[mode],
  ...THEME_COLORS[color][mode],
});

const STATUSES = [
  'success',
  'successSoft',
  'warning',
  'warningSoft',
  'danger',
  'dangerSoft',
  'info',
  'infoSoft',
] as const satisfies readonly ColorToken[];
const statuses = (mode: ThemeName) =>
  Object.fromEntries(STATUSES.map((k) => [k, tokens.color[mode][k]])) as Pick<
    Colors,
    (typeof STATUSES)[number]
  >;

export type Shell = 'dark' | SidebarPreset;
/** The colours inside a sidebar or a top bar that is not the page's own. */
export function shellColors(name: Shell, mode: ThemeName, color: ThemeColor): Colors {
  if (name === 'dark')
    return { ...pageColors('dark', color), ...DARK_SHELL[mode], ...statuses('dark') };
  const own = SIDEBAR_PRESETS[name];
  return { ...own[mode], background: own[mode].muted, ...statuses(own.tone[mode]) };
}

/** A filled button under the pointer: a tenth away from its text, so the text only gets clearer. */
export function hoverColor(fill: string, text: string): string {
  const part = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const [r, g, b] = part(text) as [number, number, number];
  const to = (r * 299 + g * 587 + b * 114) / 1000 > 128 ? 0 : 255;
  return `#${part(fill)
    .map((c) =>
      Math.round(c * 0.9 + to * 0.1)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

/** What a button that deletes is made of. */
export function destructiveColors(mode: ThemeName, color: ThemeColor) {
  const c = pageColors(mode, color);
  return REDDISH_COLORS.includes(color)
    ? { fill: c.surface, hover: c.background, text: c.danger, line: c.danger }
    : { fill: c.danger, hover: hoverColor(c.danger, c.onPrimary), text: c.onPrimary, line: null };
}

/* ---------- look.css ---------- */

const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const vars = (o: Record<string, string>) =>
  Object.entries(o).map(
    ([k, v]) => `--tably-${kebab(k)}: ${v.startsWith('#') ? v.toLowerCase() : v};`,
  );
const rule = (selector: string, lines: string[], indent = '  ') =>
  `${indent}${selector} {\n${lines.map((l) => `${indent}  ${l}\n`).join('')}${indent}}\n`;
/** The theme colour's dark version, for the dark sidebar and top bar in the light theme. */
const onDark = (a: Accent) => ({
  onDarkPrimary: a.primary,
  onDarkPrimarySoft: a.primarySoft,
  onDarkOnPrimary: a.onPrimary,
});

/** Everything the look changes, on the screen only: paper has the light theme, Inter and today's corners. */
export function lookCss(): string {
  const keys = <T extends object>(o: T) => Object.keys(o) as (keyof T & string)[];
  const css: string[] = [];
  for (const color of keys(THEME_COLORS)) {
    const c = THEME_COLORS[color];
    const own = (mode: ThemeName) =>
      vars({
        ...c[mode],
        primaryHover: hoverColor(c[mode].primary, c[mode].onPrimary),
        ...(REDDISH_COLORS.includes(color)
          ? {}
          : { destructiveHover: destructiveColors(mode, color).hover }),
        textMuted: TEXT_MUTED[mode],
      });
    css.push(rule(`html[data-color='${color}']`, [...own('light'), ...vars(onDark(c.dark))]));
    css.push(rule(`html.dark[data-color='${color}']`, own('dark')));
  }
  css.push(
    rule(REDDISH_COLORS.map((c) => `html[data-color='${c}']`).join(',\n  '), [
      '--tably-destructive: var(--tably-surface);',
      '--tably-destructive-hover: var(--tably-background);',
      '--tably-on-destructive: var(--tably-danger);',
      '--tably-destructive-line: var(--tably-danger);',
    ]),
  );
  for (const mode of ['light', 'dark'] as const) {
    const at = mode === 'light' ? 'html' : 'html.dark';
    css.push(
      rule(`${at} [data-shell='dark']`, [
        ...vars({
          ...DARK_SHELL[mode],
          text: tokens.color.dark.text,
          textMuted: TEXT_MUTED.dark,
          ...statuses('dark'),
        }),
        '--tably-primary: var(--tably-on-dark-primary);',
        '--tably-primary-soft: var(--tably-on-dark-primary-soft);',
        '--tably-on-primary: var(--tably-on-dark-on-primary);',
        'color-scheme: dark;',
      ]),
    );
    for (const name of keys(SIDEBAR_PRESETS))
      css.push(
        rule(`${at} [data-shell='${name}']`, [
          ...vars(shellColors(name, mode, 'teal')),
          `color-scheme: ${SIDEBAR_PRESETS[name].tone[mode]};`,
        ]),
      );
  }
  css.push(rule(`html [data-shell='transparent']`, ['--tably-surface: var(--tably-background);']));
  for (const name of keys(RADII))
    if (name !== 'medium')
      css.push(
        rule(
          `html[data-radius='${name}']`,
          keys(RADII[name]).map((k) => `--tably-radius-${k}: ${RADII[name][k]};`),
        ),
      );
  for (const name of keys(FONTS))
    if (name !== 'system')
      css.push(
        rule(`html[data-font='${name}']`, [
          `--tably-font: ${FONTS[name].family.replaceAll('"', "'")};`,
        ]),
      );
  return `/*
 * HQ's looks. Written by src/look.ts (\`pnpm --filter @tably/ui look\`): change that file, not this one.
 */
@import '@fontsource-variable/dm-sans';
@import '@fontsource-variable/nunito';
@import '@fontsource-variable/open-sans';
@import '@fontsource-variable/roboto';
@import '@fontsource-variable/source-serif-4';
@import '@fontsource/lato/400.css';
@import '@fontsource/lato/500.css';
@import '@fontsource/lato/600.css';
@import '@fontsource/lato/700.css';
@import '@fontsource/poppins/400.css';
@import '@fontsource/poppins/500.css';
@import '@fontsource/poppins/600.css';
@import '@fontsource/poppins/700.css';

@media screen {
${css.join('\n')}}

@media print {
${rule('html.dark', [...vars(tokens.color.light), 'color-scheme: light;'])}}
`;
}
