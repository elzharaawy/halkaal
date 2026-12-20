/*
 * Makes a Tably CA for Relay certificates and prints it as the two API environment variables
 * (RELAY_CA_CERT, RELAY_CA_KEY), with line breaks written as \n. Keep the key secret: it signs every Relay's
 * certificate. Usage: pnpm --filter @tably/api relay:ca
 */
import { createRelayCa } from '../src/relay/certificates';

const ca = createRelayCa();
const line = (pem: string) => JSON.stringify(pem.trim()).slice(1, -1);
console.info(`RELAY_CA_CERT="${line(ca.cert)}"`);
console.info(`RELAY_CA_KEY="${line(ca.key)}"`);
