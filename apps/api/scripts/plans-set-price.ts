// Tably's operator sets a plan's real price (docs/phase-7-plan.md §14.5), as the schema owner:
//   pnpm --filter @tably/api plans:set-price <plan> <dollars> [--processor-price <price id>]
// e.g. `plans:set-price pro 149.00`. Production refuses to start while any plan still has its placeholder price.
import { existsSync } from 'node:fs';
import { userInfo } from 'node:os';
import { formatMinor, parseMajor } from '@tably/domain';
import { setPlanPrice } from '../src/billing/set-price';
import { createDb } from '../src/db';

for (const file of ['.env', '../../.env']) {
  if (existsSync(file)) {
    process.loadEnvFile(file);
    break;
  }
}

const args = process.argv.slice(2);
const flag = args.indexOf('--processor-price');
const processorPriceId = flag >= 0 ? args[flag + 1] : undefined;
const [key, dollars] = args.filter((_, i) => flag < 0 || (i !== flag && i !== flag + 1));
if (!key || !dollars) {
  console.error('Usage: plans:set-price <plan> <dollars> [--processor-price <price id>]');
  process.exit(2);
}
const url = process.env.DATABASE_OWNER_URL;
if (!url)
  throw new Error('DATABASE_OWNER_URL is not set (plan prices are set as the schema owner)');

const priceMinor = parseMajor(dollars);
if (priceMinor === null) throw new Error(`"${dollars}" is not an amount in dollars`);
const { db, pool } = createDb(url);
try {
  await setPlanPrice(db, { key, priceMinor, by: userInfo().username, processorPriceId });
  console.info(`${key}: ${formatMinor(priceMinor)} per location per month`);
} finally {
  await pool.end();
}
