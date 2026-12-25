/**
 * Tably design tokens. The source of truth is docs/design/03 launch screens/tokens.json (checked
 * against the "00 design system" images); this file mirrors it, and src/styles.css mirrors this file
 * as CSS variables (--tably-*) and Tailwind theme values. Tests keep all three in step.
 *
 * Tailwind names: the colour tokens keep their design names (bg-background, bg-surface, bg-muted,
 * border-border, bg-primary, bg-primary-soft, text-on-primary, text-success, bg-success-soft, ...)
 * except `text` and `text-muted`, which are `foreground` and `muted-foreground` in class names
 * (text-foreground, text-muted-foreground) so they do not read as `text-text`.
 */
export const tokens = {
  color: {
    light: {
      background: '#F8FAFC',
      surface: '#FFFFFF',
      muted: '#F1F5F9',
      border: '#E2E8F0',
      text: '#0F172A',
      textMuted: '#64748B',
      primary: '#0F766E',
      primarySoft: '#CCFBF1',
      onPrimary: '#FFFFFF',
      success: '#15803D',
      successSoft: '#DCFCE7',
      warning: '#B45309',
      warningSoft: '#FEF3C7',
      danger: '#DC2626',
      dangerSoft: '#FEE2E2',
      info: '#2563EB',
      infoSoft: '#DBEAFE',
    },
    dark: {
      background: '#0B0F14',
      surface: '#111827',
      muted: '#1F2937',
      border: '#2A3441',
      text: '#F1F5F9',
      textMuted: '#94A3B8',
      primary: '#14B8A6',
      primarySoft: '#134E4A',
      onPrimary: '#04201D',
      success: '#4ADE80',
      successSoft: '#14532D',
      warning: '#FBBF24',
      warningSoft: '#451A03',
      danger: '#F87171',
      dangerSoft: '#450A0A',
      info: '#60A5FA',
      infoSoft: '#172554',
    },
  },
  font: {
    sans: '"Inter Variable", Inter, system-ui, sans-serif',
    weight: { regular: 400, medium: 500, semibold: 600, bold: 700 },
  },
  /** Font size / line height in px. Tailwind: text-caption, text-body-sm, ... text-amount-lg. */
  type: {
    caption: [12, 16],
    'body-sm': [13, 18],
    body: [14, 20],
    'body-lg': [16, 24],
    'title-sm': [18, 24],
    title: [22, 28],
    display: [26, 32],
    'amount-lg': [44, 48],
  },
  /** 8px grid with 4px half-steps: in Tailwind, 1 spacing step = 8px (p-0.5 = 4px, h-5 = 40px). */
  spacingUnitPx: 8,
  /** Tailwind: rounded-sm, rounded-md, rounded-lg, rounded-xl, rounded-full (pill). */
  radius: { sm: '6px', md: '8px', lg: '10px', xl: '12px', pill: '999px' },
  /** px. In Tailwind steps: touch-min h-6, touch-large h-7, hq-control h-4.5, hq-input h-5. */
  size: {
    touchMin: 48,
    touchLarge: 56,
    hqControl: 36,
    hqInput: 40,
    terminalTopbar: 72,
    hqTopbar: 64,
    hqSidebar: 256,
  },
  border: { width: 1, focusWidth: 2 },
  /** Borders over shadows: cards use a 1px border; modals add this shadow over the scrim. */
  elevation: {
    modalShadow: '0 24px 64px rgba(15, 23, 42, 0.25)',
    scrim: 'rgba(15, 23, 42, 0.45)',
  },
} as const;

export type ThemeName = keyof typeof tokens.color;
export type ColorToken = keyof typeof tokens.color.light;
export type TypeToken = keyof typeof tokens.type;
