/**
 * How HQ looks for one person on one browser. It is kept in a cookie that the server reads, so the first paint is already
 * right. Nothing in it is trusted: a value that is not in its list counts as the default.
 */
export const LOOK_COOKIE = 'tably_look';

export const LOOK_CHOICES = {
  /** The sidebar: whole, or a bar of icons. */
  sidebar: ['expanded', 'collapsed'],
} as const;

export type Look = { [K in keyof typeof LOOK_CHOICES]: (typeof LOOK_CHOICES)[K][number] };

export const DEFAULT_LOOK: Look = { sidebar: 'expanded' };

/** The look in a `Cookie` header (or `document.cookie`). */
export function readLook(cookies: string | null | undefined): Look {
  const raw = cookies
    ?.split(/;\s*/)
    .find((c) => c.startsWith(`${LOOK_COOKIE}=`))
    ?.slice(LOOK_COOKIE.length + 1);
  const look = { ...DEFAULT_LOOK };
  if (!raw) return look;
  let saved: URLSearchParams;
  try {
    saved = new URLSearchParams(decodeURIComponent(raw));
  } catch {
    return look;
  }
  for (const key of Object.keys(LOOK_CHOICES) as (keyof Look)[]) {
    const value = LOOK_CHOICES[key].find((v) => v === saved.get(key));
    if (value) look[key] = value;
  }
  return look;
}

/** The cookie that keeps a look for a year. Not a secret, and written by the page itself: no request, no waiting. */
export function lookCookie(look: Look, secure: boolean): string {
  const value = encodeURIComponent(new URLSearchParams(look).toString());
  return `${LOOK_COOKIE}=${value}; Path=/; Max-Age=31536000; SameSite=Lax${secure ? '; Secure' : ''}`;
}
