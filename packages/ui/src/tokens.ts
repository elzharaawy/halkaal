/**
 * Tably design tokens. src/styles.css mirrors these as CSS variables and Tailwind theme values;
 * tokens.test.ts keeps the two in step.
 */
export const tokens = {
  font: {
    sans: '"Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
  },
  /** 8px grid: in Tailwind, 1 spacing step = 8px (p-1 = 8px, p-2 = 16px, h-5 = 40px). */
  spacingUnitPx: 8,
  radius: { sm: '4px', md: '8px', lg: '8px', full: '9999px' },
  color: {
    light: {
      background: '#ffffff',
      foreground: '#0b1220',
      surface: '#f8fafc',
      muted: '#f1f5f9',
      mutedForeground: '#475569',
      border: '#e2e8f0',
      input: '#cbd5e1',
      primary: '#0F766E',
      primaryHover: '#115E59',
      primaryForeground: '#ffffff',
      primarySubtle: '#ccfbf1',
      ring: '#0F766E',
      success: '#15803d',
      warning: '#b45309',
      danger: '#b91c1c',
      info: '#1d4ed8',
    },
    dark: {
      background: '#0b1215',
      foreground: '#e6edf0',
      surface: '#11191d',
      muted: '#1a2428',
      mutedForeground: '#94a3b8',
      border: '#26343a',
      input: '#334249',
      primary: '#0F766E',
      primaryHover: '#14958a',
      primaryForeground: '#ffffff',
      primarySubtle: '#123b38',
      ring: '#2dd4bf',
      success: '#4ade80',
      warning: '#fbbf24',
      danger: '#f87171',
      info: '#60a5fa',
    },
  },
} as const;

export type ThemeName = keyof typeof tokens.color;
