import { describe, expect, it } from 'vitest';
import {
  destructiveColors,
  FONTS,
  hoverColor,
  lookCss,
  MAIN_THEME_COLORS,
  MORE_THEME_COLORS,
  pageColors,
  RADII,
  shellColors,
  SIDEBAR_PRESETS,
  THEME_COLORS,
  type Shell,
  type ThemeColor,
} from './look';
import { tokens, type ColorToken } from './tokens';

const MODES = ['light', 'dark'] as const;
const COLORS = Object.keys(THEME_COLORS) as ThemeColor[];
const SHELLS = ['dark', ...Object.keys(SIDEBAR_PRESETS)] as Shell[];

/** WCAG contrast between two hex colours. */
function contrast(a: string, b: string): number {
  const light = (hex: string) => {
    const [r, g, b] = [1, 3, 5]
      .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** Every text on every ground it is used on. */
const TEXT_ON: [text: ColorToken, on: ColorToken[]][] = [
  ['text', ['background', 'surface', 'muted', 'primarySoft']],
  ['textMuted', ['background', 'surface', 'muted']],
  ['primary', ['background', 'surface', 'muted', 'primarySoft']],
  ['onPrimary', ['primary']],
  ['success', ['successSoft']],
  ['warning', ['warningSoft']],
];
/** Below 4.5:1 in the design itself (docs/design/03): they are the same in every look, so no look can help or harm them. */
const FROM_THE_DESIGN: [ColorToken, ColorToken][] = [
  ['danger', 'dangerSoft'],
  ['info', 'infoSoft'],
];

const tooPale = (c: Record<ColorToken, string>, where: string, on = TEXT_ON) =>
  on.flatMap(([text, grounds]) =>
    grounds
      .filter((g) => contrast(c[text], c[g]) < 4.5)
      .map((g) => `${where}: ${text} on ${g} ${contrast(c[text], c[g]).toFixed(2)}`),
  );

describe('text can be read in every look (4.5:1)', () => {
  it('on the page, in each theme colour, light and dark, also on a chosen row', () => {
    const page: typeof TEXT_ON = [...TEXT_ON, ['textMuted', ['primarySoft']]];
    expect(
      MODES.flatMap((m) => COLORS.flatMap((c) => tooPale(pageColors(m, c), `${m} ${c}`, page))),
    ).toEqual([]);
  });

  it('on a normal button under the pointer', () => {
    for (const m of MODES)
      for (const c of COLORS) {
        const { primary, onPrimary } = pageColors(m, c);
        expect(contrast(onPrimary, hoverColor(primary, onPrimary))).toBeGreaterThan(
          contrast(onPrimary, primary),
        );
      }
  });

  it('in the dark and in each custom sidebar, and in the dark top bar, with each theme colour', () => {
    const wrong = MODES.flatMap((m) =>
      COLORS.flatMap((c) =>
        SHELLS.flatMap((s) => tooPale(shellColors(s, m, c), `${m} ${c}, sidebar ${s}`)),
      ),
    );
    expect(wrong).toEqual([]);
  });

  it('on a button that deletes', () => {
    for (const m of MODES)
      for (const c of COLORS) {
        const d = destructiveColors(m, c);
        expect(contrast(d.text, d.fill), `${m} ${c}`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(d.text, d.hover), `${m} ${c}, hover`).toBeGreaterThanOrEqual(4.5);
      }
  });

  it('and the focus ring stands out from what is around it (3:1)', () => {
    for (const m of MODES)
      for (const c of COLORS) {
        const page = pageColors(m, c);
        expect(contrast(page.primary, page.background)).toBeGreaterThanOrEqual(3);
        for (const s of SHELLS) {
          const own = shellColors(s, m, c);
          expect(contrast(own.primary, own.surface), `${m} ${c} ${s}`).toBeGreaterThanOrEqual(3);
        }
      }
  });
});

describe('what a look never changes', () => {
  it('success, warning, danger and info are the design’s light or dark ones, everywhere', () => {
    const status = (c: Record<ColorToken, string>) =>
      Object.fromEntries(
        Object.entries(c).filter(([k]) => /^(success|warning|danger|info)/.test(k)),
      );
    const design = MODES.map((m) => status(tokens.color[m]));
    for (const m of MODES)
      for (const c of COLORS) {
        expect(status(pageColors(m, c))).toEqual(status(tokens.color[m]));
        for (const s of SHELLS) expect(design).toContainEqual(status(shellColors(s, m, c)));
      }
    expect(lookCss()).not.toMatch(/data-color[^}]*--tably-(success|warning|danger|info)[a-z-]*:/);
    // Said here, so a change of the design shows up: only these two are paler, and only in the light theme.
    for (const [text, on] of FROM_THE_DESIGN) {
      expect(contrast(tokens.color.light[text], tokens.color.light[on])).toBeLessThan(4.5);
      expect(contrast(tokens.color.light[text], tokens.color.light.surface)).toBeGreaterThan(4.5);
      expect(contrast(tokens.color.dark[text], tokens.color.dark[on])).toBeGreaterThan(4.5);
    }
  });

  it('a button that deletes never looks like a normal one', () => {
    for (const m of MODES)
      for (const c of COLORS) {
        const d = destructiveColors(m, c);
        const { primary, danger, surface } = pageColors(m, c);
        // Filled in another colour, or, in the reddish themes, only outlined.
        if (c === 'red' || c === 'rose') expect(d).toMatchObject({ fill: surface, line: danger });
        else {
          expect(d).toMatchObject({ fill: danger, line: null });
          expect(hueGap(primary, danger), `${m} ${c}`).toBeGreaterThan(20);
        }
      }
  });

  it('the default is Tably as it was: teal, Inter, corners of 6 to 12px', () => {
    const light = pageColors('light', 'teal');
    expect(light).toEqual({ ...tokens.color.light, textMuted: light.textMuted });
    expect(FONTS.system.family).toBe(tokens.font.sans);
    expect(RADII.medium).toEqual({ sm: '6px', md: '8px', lg: '10px', xl: '12px' });
  });
});

/** Degrees between two colours on the wheel. */
function hueGap(a: string, b: string): number {
  const hue = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [
      number,
      number,
      number,
    ];
    const max = Math.max(r, g, b);
    const d = max - Math.min(r, g, b);
    const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return h * 60;
  };
  const gap = Math.abs(hue(a) - hue(b)) % 360;
  return Math.min(gap, 360 - gap);
}

describe('look.css', () => {
  it('is what look.ts says (pnpm --filter @tably/ui look writes it again)', async () => {
    await expect(lookCss()).toMatchFileSnapshot('./look.css');
  });
  it('has the presets asked for, and only those', () => {
    expect([...MAIN_THEME_COLORS, ...MORE_THEME_COLORS].sort()).toEqual([...COLORS].sort());
    expect(Object.values(SIDEBAR_PRESETS).map((p) => `${p.label} ${p.light.surface}`)).toEqual([
      'Blue #0062FF',
      'Slate #1F2937',
      'Teal #0E766E',
      'Plum #5B21B6',
      'Rose #9F1239',
      'Mist #E2E8F0',
    ]);
  });
});
