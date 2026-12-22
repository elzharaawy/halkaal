/** Server-side configuration for HQ. Browsers never see these values. */
export const apiUrl = (process.env.API_URL ?? 'http://127.0.0.1:4000').replace(/\/$/, '');

export function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (secret && secret.length >= 32) return secret;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('SESSION_SECRET (at least 32 characters) is required in production');
  }
  return 'dev-only-hq-session-secret-change-me-please';
}

/** The guest storefront site, for links to published pages (phase 7). */
export const storefrontUrl = (process.env.STOREFRONT_URL ?? 'http://localhost:5174').replace(
  /\/$/,
  '',
);
