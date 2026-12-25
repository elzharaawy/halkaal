import { existsSync } from 'node:fs';
import { schema } from '@tably/db/pg';
import { eq } from 'drizzle-orm';
import { createDb } from '../src/db';
import { demoSettings } from '../src/seed/demo-settings';
import { seedDemoDiscounts } from '../src/seed/seed-discounts';
import { seedDemoFloor } from '../src/seed/seed-floor';
import { seedDemoLabour } from '../src/seed/seed-labour';
import { seedDemoCustomers } from '../src/seed/seed-customers';
import { seedDemoLeave } from '../src/seed/seed-leave';
import { seedDemoMenu } from '../src/seed/seed-menu';
import { seedDemoPhotos } from '../src/seed/seed-photos';
import { assertOnlyDemo, seedStagingPlan } from '../src/seed/seed-staging';
import { seedDemoStock } from '../src/seed/seed-stock';
import {
  DEMO_KDS_ID,
  DEMO_MANAGER,
  DEMO_SEED_IDS,
  seedOrganisation,
} from '../src/seed/seed-organisation';

for (const file of ['.env', '../../.env']) {
  if (existsSync(file)) {
    process.loadEnvFile(file);
    break;
  }
}

const url = process.env.DATABASE_OWNER_URL;
if (!url) throw new Error('DATABASE_OWNER_URL is not set (the seed runs as the schema owner)');
const demo = demoSettings(process.env);

const DEMO_LOCATION_LIMIT = 1_000;
const { ownerPassword, deviceToken, kdsToken, staffPin, managerPin } = demo;

const { db, pool } = createDb(url);
if (demo.staging) await assertOnlyDemo(db, DEMO_SEED_IDS.org);
await seedOrganisation(db, {
  ids: DEMO_SEED_IDS,
  orgName: 'Harbour Hospitality Group',
  orgSlug: 'harbour-hospitality',
  businessName: demo.businessName,
  locationName: 'Camden High St',
  ownerEmail: 'owner@harbour.test',
  ownerName: 'Olivia Harbour',
  ownerPassword,
  staffName: 'Marco Rossi',
  staffPin,
  deviceName: 'Camden Terminal 1',
  deviceToken,
  manager: { ...DEMO_MANAGER, pin: managerPin },
  kitchenDisplay: { id: DEMO_KDS_ID, name: 'Camden Kitchen', token: kdsToken },
});
// The demo organisation is on a Pro trial like any other, but browser tests keep adding locations to it, so Tably's
// own limit for it is set high (the per-organisation limit an operator may set). Development only.
if (!demo.staging)
  await db
    .update(schema.subscriptions)
    .set({ locationLimit: DEMO_LOCATION_LIMIT })
    .where(eq(schema.subscriptions.orgId, DEMO_SEED_IDS.org));
const menuResult = await seedDemoMenu(db, DEMO_SEED_IDS.org, DEMO_SEED_IDS.business);
await seedDemoDiscounts(db, DEMO_SEED_IDS.org, DEMO_SEED_IDS.business);
const floorCreated = await seedDemoFloor(db, {
  orgId: DEMO_SEED_IDS.org,
  businessId: DEMO_SEED_IDS.business,
  locationId: DEMO_SEED_IDS.location,
});
const stockCreated = await seedDemoStock(db, DEMO_SEED_IDS.org, DEMO_SEED_IDS.business);
const labourCreated = await seedDemoLabour(db, {
  orgId: DEMO_SEED_IDS.org,
  businessId: DEMO_SEED_IDS.business,
  locationId: DEMO_SEED_IDS.location,
  staff: [
    {
      membershipId: DEMO_SEED_IDS.staffMembership,
      jobs: [
        { role: 'Server', rateMinor: 1_250 },
        { role: 'Bartender', rateMinor: 1_400 },
      ],
    },
    {
      membershipId: DEMO_MANAGER.membershipId,
      jobs: [{ role: 'Manager', rateMinor: 0 }],
      salaryMinor: 5_800_000,
    },
  ],
});
const leaveCreated = await seedDemoLeave(db, {
  orgId: DEMO_SEED_IDS.org,
  businessId: DEMO_SEED_IDS.business,
});
const customersCreated = await seedDemoCustomers(db, {
  orgId: DEMO_SEED_IDS.org,
  businessId: DEMO_SEED_IDS.business,
});
let pictures = 0;
if (demo.staging) {
  pictures = await seedDemoPhotos(db, {
    orgId: DEMO_SEED_IDS.org,
    businessId: DEMO_SEED_IDS.business,
  });
  await seedStagingPlan(db, DEMO_SEED_IDS.org);
}
await pool.end();

// A test copy's log never shows how to sign in: `./tably logins` on the server does.
if (demo.staging)
  console.info(
    `Seeded the test copy: ${demo.businessName}, ${pictures} pictures, test plan prices`,
  );
else
  console.info(`Seeded Harbour Hospitality Group > ${demo.businessName} > Camden High St
  HQ login:      owner@harbour.test / ${ownerPassword}
  Staff PIN:     Marco Rossi / ${staffPin} (staff), Ana Costa / ${managerPin} (manager)
  Device token:  ${deviceToken} (terminal), ${kdsToken} (kitchen display)
  Menu:          ${menuResult === 'created' ? 'demo menu created' : menuResult === 'updated' ? 'demo menu moved to US dollars' : 'demo menu already up to date'}
  Staff pay:     ${labourCreated ? '5 job roles, rates for Marco and Ana, New York labour rules' : 'already has job roles (left as is)'}
  Leave:         ${leaveCreated ? 'paid time off, sick and unpaid leave policies' : 'already has leave policies (left as is)'}
  Customers:     ${customersCreated ? '3 demo customers, 2 with guest credit' : 'already has customers (left as is)'}
  Stock:         ${stockCreated ? 'demo stock catalogue and 7 suppliers created' : 'already has stock or suppliers (left as is)'}
  Floor plan:    ${floorCreated ? '13 demo tables created' : 'already has tables (left as is)'}`);
