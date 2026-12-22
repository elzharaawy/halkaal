// Tably's operator keeps an organisation's plan by hand while Tably takes no card payments (docs/phase-7-plan.md §0),
// as the schema owner. A dry run unless --yes; every applied change is recorded with who, when and why.
//   pnpm --filter @tably/api subscription:manual <org id or slug> activate --plan pro --until 2027-01-31 --by "Name" --reason "Paid by bank transfer, invoice 12"
//   pnpm --filter @tably/api subscription:manual <org> extend --until 2027-02-28 --by "Name" --reason "..." --yes
//   pnpm --filter @tably/api subscription:manual <org> cancel --by "Name" --reason "..." --yes
import { existsSync } from 'node:fs';
import { userInfo } from 'node:os';
import { parseArgs } from 'node:util';
import {
  MANUAL_ACTIONS,
  ManualChangeError,
  manualChange,
  type ManualAction,
} from '../src/billing/manual';
import { createDb } from '../src/db';

for (const file of ['.env', '../../.env']) {
  if (existsSync(file)) {
    process.loadEnvFile(file);
    break;
  }
}

const usage =
  'Usage: subscription:manual <org id or slug> <activate|extend|cancel> [--plan <key>] [--until YYYY-MM-DD] --by "<your name>" --reason "<why>" [--yes]';
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    plan: { type: 'string' },
    until: { type: 'string' },
    by: { type: 'string' },
    reason: { type: 'string' },
    yes: { type: 'boolean', default: false },
  },
});
const [org, action] = positionals;
if (
  !org ||
  !action ||
  !(MANUAL_ACTIONS as readonly string[]).includes(action) ||
  positionals.length > 2
) {
  console.error(usage);
  process.exit(2);
}
const url = process.env.DATABASE_OWNER_URL;
if (!url)
  throw new Error('DATABASE_OWNER_URL is not set (plans are kept by hand as the schema owner)');

const { db, pool } = createDb(url);
try {
  const result = await manualChange(
    db,
    {
      org,
      action: action as ManualAction,
      planKey: values.plan,
      until: values.until,
      by: values.by ?? '',
      reason: values.reason ?? '',
      osUser: userInfo().username,
    },
    { apply: values.yes },
  );
  console.info(`${result.orgName} (${result.orgId}): ${result.action}`);
  console.info(`  before: ${JSON.stringify(result.before)}`);
  console.info(`  after:  ${JSON.stringify(result.after)}`);
  console.info(
    result.applied ? 'Done, and recorded.' : 'Dry run: nothing changed. Add --yes to apply.',
  );
} catch (error) {
  if (error instanceof ManualChangeError) {
    console.error(error.message);
    process.exitCode = 1;
  } else throw error;
} finally {
  await pool.end();
}
