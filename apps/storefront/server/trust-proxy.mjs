/**
 * TRUST_PROXY as the API reads it (`apps/api/src/config.ts`): which proxies may say how a visitor reached us
 * (`X-Forwarded-Proto`, `X-Forwarded-For`): `true`, a number of hops, or addresses / CIDRs separated by commas. Unset: none.
 * `apps/storefront/server/trust-proxy.mjs` is the same file (a test keeps them equal).
 * @param {string | undefined} value
 * @returns {boolean | number | string[]}
 */
export function trustedProxies(value) {
  if (!value || value === 'false') return false;
  if (value === 'true') return true;
  if (/^\d+$/.test(value)) return Number(value);
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}
