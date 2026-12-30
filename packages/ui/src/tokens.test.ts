import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { tokens } from './tokens';

const root = path.resolve(process.cwd(), '../..');
const design = JSON.parse(
  readFileSync(path.join(root, 'docs/design/03 launch screens/tokens.json'), 'utf8'),
) as {
  color: Record<'light' | 'dark', Record<string, { $value: string }>>;
  typography: { scale: Record<string, { size: number; lineHeight: number }> };
  radius: Record<string, number>;
  size: Record<string, number>;
};
const css = readFileSync(path.resolve(process.cwd(), 'src/styles.css'), 'utf8').toLowerCase();

const camel = (s: string) => s.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** The CSS block for a theme: `:root { ... }` or `.dark, [data-theme='dark'] { ... }`. */
function block(theme: 'light' | 'dark') {
  const start = css.indexOf(theme === 'light' ? ':root {' : ".dark,\n[data-theme='dark'] {");
  expect(start).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf('}', start));
}

describe('tokens match the design (docs/design/03 launch screens/tokens.json)', () => {
  for (const theme of ['light', 'dark'] as const) {
    it(`${theme} colours`, () => {
      const ours = tokens.color[theme] as Record<string, string>;
      const theirs = Object.fromEntries(
        Object.entries(design.color[theme]).map(([k, v]) => [camel(k), v.$value]),
      );
      expect(ours).toEqual(theirs);
    });

    it(`styles.css declares every ${theme} colour as --tably-*`, () => {
      const css = block(theme);
      for (const [name, value] of Object.entries(tokens.color[theme]))
        expect(css).toContain(`--tably-${kebab(name)}: ${value.toLowerCase()};`);
    });
  }

  it('type scale, radius and sizes', () => {
    for (const [name, { size, lineHeight }] of Object.entries(design.typography.scale)) {
      expect(tokens.type[name as keyof typeof tokens.type]).toEqual([size, lineHeight]);
      expect(css).toContain(`--text-${name}: ${size}px;`);
      expect(css).toContain(`--text-${name}--line-height: ${lineHeight}px;`);
    }
    for (const [name, px] of Object.entries(design.radius)) {
      expect(tokens.radius[name as keyof typeof tokens.radius]).toBe(`${px}px`);
      if (name === 'pill') continue;
      expect(block('light')).toContain(`--tably-radius-${name}: ${px}px;`);
      expect(css).toContain(`--radius-${name}: var(--tably-radius-${name});`);
    }
    for (const [name, px] of Object.entries(design.size))
      expect(tokens.size[camel(name) as keyof typeof tokens.size]).toBe(px);
    expect(css).toContain('--spacing: 8px');
  });

  it('every Tailwind colour maps to a --tably-* variable', () => {
    for (const name of Object.keys(tokens.color.light)) {
      const tw =
        name === 'text' ? 'foreground' : name === 'textMuted' ? 'muted-foreground' : kebab(name);
      expect(css).toContain(`--color-${tw}: var(--tably-${kebab(name)});`);
    }
  });
});
