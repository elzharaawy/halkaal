/**
 * The storefront's security headers (phase 7 §11). Scripts only from this site with the page's nonce (no inline
 * script without it, no eval); Cloudflare Turnstile's origin joins
 * when a site key is set. No framing, no plugins,
 * forms only to this site. The dev server injects its own unsigned scripts, so `dev` leaves the CSP out.
 */
export const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';

export function securityHeaders(
  nonce: string,
  { dev = false, humanCheck = false }: { dev?: boolean; humanCheck?: boolean } = {},
) {
  // Cloudflare Turnstile (slice 9): its script and its frame, only when the storefront has a site key.
  const turnstile = humanCheck ? ` ${TURNSTILE_ORIGIN}` : '';
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'${turnstile}`,
    ...(humanCheck ? [`frame-src ${TURNSTILE_ORIGIN}`] : []),
    // Inline style attributes (Radix positions popovers with them); no inline script is allowed.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
  const headers: Record<string, string> = {
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  };
  if (!dev) headers['Content-Security-Policy'] = csp;
  return headers;
}
