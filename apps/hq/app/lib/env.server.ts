/** Server-side configuration for HQ. Browsers never see these values. */
export const apiUrl = (process.env.API_URL ?? 'http://127.0.0.1:4000').replace(/\/$/, '');

/** The development fallback and `.env.example`'s value are in git: production refuses them (review of slice 9). */
const isDevSecret = (value: string) => /change-me|dev-only/i.test(value);

export function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  const production = process.env.NODE_ENV === 'production';
  if (secret && secret.length >= 32 && !(production && isDevSecret(secret))) return secret;
  if (production) {
    throw new Error(
      'SESSION_SECRET (at least 32 characters, not the one from .env.example) is required in production',
    );
  }
  return 'dev-only-hq-session-secret-change-me-please';
}

/** The guest storefront site, for links to published pages (phase 7). */
export const storefrontUrl = (process.env.STOREFRONT_URL ?? 'http://localhost:5174').replace(
  /\/$/,
  '',
);
