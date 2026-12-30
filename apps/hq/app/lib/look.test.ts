import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  CARRY_OVER_THEME,
  DEFAULT_LOOK,
  LOOK_CHOICES,
  lookAttributes,
  lookCookie,
  readLook,
  shellOf,
  type Look,
} from './look';

const kept = (value: string) => `tably_look=${encodeURIComponent(value)}`;

describe('the look cookie', () => {
  it('is read back as it was written, among other cookies', () => {
    const look: Look = {
      mode: 'dark',
      color: 'ocean',
      tone: 'plum',
      topbar: 'transparent',
      layout: 'boxed',
      sidebar: 'collapsed',
      radius: 'rounded',
      font: 'source-serif',
    };
    const cookie = lookCookie(look, true);
    expect(cookie).toMatch(/; Path=\/; Max-Age=31536000; SameSite=Lax; Secure$/);
    expect(readLook(`tably_location=abc; ${cookie.split(';')[0]}; x=y`)).toEqual(look);
    expect(lookCookie(DEFAULT_LOOK, false)).not.toContain('Secure');
  });

  it('knows every choice, and the first visit has Tably as it was', () => {
    for (const [key, values] of Object.entries(LOOK_CHOICES))
      for (const value of values)
        expect(readLook(kept(`${key}=${value}`))).toEqual({ ...DEFAULT_LOOK, [key]: value });
    expect(readLook(null)).toEqual(DEFAULT_LOOK);
    expect(lookAttributes(DEFAULT_LOOK).className).toBeUndefined();
    expect(shellOf(DEFAULT_LOOK.tone)).toBeUndefined();
  });

  it('takes nothing that is not in its lists', () => {
    for (const value of [
      '',
      '%',
      '%E0%A4%A',
      'sidebar%3Dhidden',
      'sidebar%3D%3Cscript%3E',
      '__proto__%3Dx',
      kept('color=#ff0000').slice(11),
      kept("tone=blue'] *{}&radius=99px&font=Comic Sans&mode=constructor").slice(11),
    ])
      expect(readLook(`tably_look=${value}`)).toEqual(DEFAULT_LOOK);
  });
});

/** Runs the script that stands at the top of every page. */
function carryOver(theme: string | null, cookie = '') {
  const store = new Map(theme === null ? [] : [['tably-theme', theme]]);
  const classes = new Set<string>();
  const document = {
    cookie,
    documentElement: { classList: { add: (c: string) => classes.add(c) } },
  };
  runInNewContext(CARRY_OVER_THEME, {
    document,
    location: { protocol: 'https:' },
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      removeItem: (k: string) => store.delete(k),
    },
  });
  return { cookie: document.cookie, dark: classes.has('dark'), left: store.size };
}

describe('the theme chosen before the cookie', () => {
  it('moves into it once, beside what is there', () => {
    const first = carryOver('dark');
    expect(first).toMatchObject({ dark: true, left: 0 });
    expect(readLook(first.cookie)).toEqual({ ...DEFAULT_LOOK, mode: 'dark' });
    expect(first.cookie).toMatch(/; Path=\/; Max-Age=31536000; SameSite=Lax; Secure$/);

    const beside = carryOver('dark', `a=b; ${kept('sidebar=collapsed')}`);
    expect(readLook(beside.cookie)).toEqual({
      ...DEFAULT_LOOK,
      mode: 'dark',
      sidebar: 'collapsed',
    });
    expect(readLook(carryOver('light').cookie).mode).toBe('light');
  });

  it('does nothing without one, and never overrules the cookie', () => {
    expect(carryOver(null)).toEqual({ cookie: '', dark: false, left: 0 });
    const cookie = kept('mode=light&color=red');
    expect(carryOver('dark', cookie)).toEqual({ cookie, dark: false, left: 0 });
    expect(readLook(carryOver('<script>').cookie).mode).toBe('light');
  });
});
