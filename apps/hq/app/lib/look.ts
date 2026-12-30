import {
  FONTS,
  RADII,
  SIDEBAR_PRESETS,
  THEME_COLORS,
  type FontChoice,
  type RadiusChoice,
  type SidebarPreset,
  type ThemeColor,
} from '@tably/ui/look';

/**
 * How HQ looks for one person on one browser. It is kept in a cookie that the server reads, so the first paint is already
 * right. Nothing in it is trusted: a value that is not in its list counts as the default.
 */
export const LOOK_COOKIE = 'tably_look';

const keys = <T extends string>(of: Record<T, unknown>) => Object.keys(of) as T[];
export const LOOK_CHOICES = {
  mode: ['light', 'dark'],
  color: keys<ThemeColor>(THEME_COLORS),
  /** The sidebar's colour: the theme's own (`light`), dark, or one of the custom ones. */
  tone: ['light', 'dark', ...keys<SidebarPreset>(SIDEBAR_PRESETS)],
  topbar: ['light', 'dark', 'transparent'],
  layout: ['full', 'boxed'],
  /** The sidebar: whole, or a bar of icons. */
  sidebar: ['expanded', 'collapsed'],
  radius: keys<RadiusChoice>(RADII),
  font: keys<FontChoice>(FONTS),
} as const;

export type Look = { [K in keyof typeof LOOK_CHOICES]: (typeof LOOK_CHOICES)[K][number] };

export const DEFAULT_LOOK: Look = {
  mode: 'light',
  color: 'teal',
  tone: 'light',
  topbar: 'light',
  layout: 'full',
  sidebar: 'expanded',
  radius: 'medium',
  font: 'system',
};

/** The look as kept in the cookie, before anything about it is checked. */
export function savedLook(cookies: string | null | undefined): string {
  const raw = cookies
    ?.split(/;\s*/)
    .find((c) => c.startsWith(`${LOOK_COOKIE}=`))
    ?.slice(LOOK_COOKIE.length + 1);
  try {
    return raw ? decodeURIComponent(raw) : '';
  } catch {
    return '';
  }
}

export function parseLook(saved: string): Look {
  const values = new URLSearchParams(saved);
  const pick = <K extends keyof Look>(key: K): Look[K] => {
    const allowed: readonly string[] = LOOK_CHOICES[key];
    const value = values.get(key);
    return value !== null && allowed.includes(value) ? (value as Look[K]) : DEFAULT_LOOK[key];
  };
  return {
    mode: pick('mode'),
    color: pick('color'),
    tone: pick('tone'),
    topbar: pick('topbar'),
    layout: pick('layout'),
    sidebar: pick('sidebar'),
    radius: pick('radius'),
    font: pick('font'),
  };
}

export const lookText = (look: Look): string => new URLSearchParams(look).toString();

/** The look in a `Cookie` header (or `document.cookie`). */
export const readLook = (cookies: string | null | undefined): Look => parseLook(savedLook(cookies));

const ATTRIBUTES = 'Path=/; Max-Age=31536000; SameSite=Lax';
/** The cookie that keeps a look for a year. Not a secret, and written by the page itself: no request, no waiting. */
export const lookCookie = (look: Look, secure: boolean): string =>
  `${LOOK_COOKIE}=${encodeURIComponent(lookText(look))}; ${ATTRIBUTES}${secure ? '; Secure' : ''}`;

/** What the look puts on `<html>`; `look.css` in @tably/ui turns it into colours, corners and a font. */
export const lookAttributes = (look: Look) => ({
  className: look.mode === 'dark' ? 'dark' : undefined,
  'data-color': look.color,
  'data-radius': look.radius,
  'data-font': look.font,
});

/** The colours of a bar of its own (`data-shell`); none = the page's. */
export const shellOf = (tone: Look['tone'] | Look['topbar']): string | undefined =>
  tone === 'light' ? undefined : tone;

/**
 * Before the cookie, light or dark was kept in localStorage (`tably-theme`), where the server cannot see it. Run before the
 * first paint: it moves that choice into the cookie, once, unless the cookie has one already.
 */
export const CARRY_OVER_THEME = `try{(function(){var s=localStorage.getItem('tably-theme');if(!s)return;
var m=document.cookie.match(/(?:^|; )${LOOK_COOKIE}=([^;]*)/),l='';try{l=m?decodeURIComponent(m[1]):''}catch(e){}
if(!/(^|&)mode=/.test(l)){s=s==='dark'?'dark':'light';
document.cookie='${LOOK_COOKIE}='+encodeURIComponent((l?l+'&':'')+'mode='+s)+'; ${ATTRIBUTES}'+(location.protocol==='https:'?'; Secure':'');
if(s==='dark')document.documentElement.classList.add('dark')}
localStorage.removeItem('tably-theme')})()}catch(e){}`;
