/*
 * Makes a Tably CA for Relay certificates, limited by name constraints to the Relay domain, and prints it as the
 * two API environment variables (RELAY_CA_CERT, RELAY_CA_KEY), with line breaks written as \n. Keep the key
 * secret: it signs every Relay's certificate. The domain must equal the API's RELAY_DOMAIN.
 *
 *   pnpm --filter @tably/api relay:ca <domain>      (or set RELAY_DOMAIN)
 */
import { createRelayCa } from '../src/relay/certificates';

const domain = process.argv[2] ?? process.env.RELAY_DOMAIN;
if (!domain) {
  console.error('Usage: pnpm --filter @tably/api relay:ca <relay domain, e.g. venue.tably.app>');
  process.exit(1);
}
const ca = createRelayCa({ domain });
const line = (pem: string) => JSON.stringify(pem.trim()).slice(1, -1);
console.info(`RELAY_DOMAIN=${domain}`);
console.info(`RELAY_CA_CERT="${line(ca.cert)}"`);
console.info(`RELAY_CA_KEY="${line(ca.key)}"`);
