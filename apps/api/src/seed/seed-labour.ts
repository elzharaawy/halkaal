import { schema } from '@tably/db/pg';
import { eq } from 'drizzle-orm';
import type { Db } from '../db';

const { jobRoles, labourSettings, staffProfiles, staffRates } = schema;

/**
 * Demo job roles with rates, the demo location's labour rules (New York: the federal overtime rule covers it), and pay
 * for the seeded staff. No minimum wage is seeded: the owner types it from the state's notice. Skips a business that
 * already has job roles.
 */
export async function seedDemoLabour(
  db: Db,
  ids: {
    orgId: string;
    businessId: string;
    locationId: string;
    staff: {
      membershipId: string;
      jobs: { role: string; rateMinor: number }[];
      salaryMinor?: number;
    }[];
  },
): Promise<boolean> {
  const existing = await db
    .select({ id: jobRoles.id })
    .from(jobRoles)
    .where(eq(jobRoles.businessId, ids.businessId))
    .limit(1);
  if (existing.length > 0) return false;
  const base = { orgId: ids.orgId, businessId: ids.businessId };
  const made = await db
    .insert(jobRoles)
    .values([
      { ...base, name: 'Server', defaultRateMinor: 1_250, tipped: true, tone: 'info' },
      { ...base, name: 'Bartender', defaultRateMinor: 1_400, tipped: true, tone: 'success' },
      { ...base, name: 'Host', defaultRateMinor: 1_650, tipped: false, tone: 'primary' },
      { ...base, name: 'Line cook', defaultRateMinor: 2_100, tipped: false, tone: 'danger' },
      { ...base, name: 'Manager', defaultRateMinor: 0, tipped: false, tone: 'warning' },
    ])
    .returning({ id: jobRoles.id, name: jobRoles.name });
  const role = (name: string) => made.find((r) => r.name === name)!.id;
  await db
    .insert(labourSettings)
    .values({ ...base, locationId: ids.locationId, state: 'NY', updatedByName: 'Tably demo' })
    .onConflictDoNothing();
  for (const s of ids.staff) {
    const first = s.jobs[0];
    await db
      .insert(staffProfiles)
      .values({
        ...base,
        membershipId: s.membershipId,
        employmentType: s.salaryMinor ? 'salaried' : 'hourly',
        exempt: Boolean(s.salaryMinor),
        salaryMinor: s.salaryMinor ?? null,
        homeLocationId: ids.locationId,
        defaultJobRoleId: first ? role(first.role) : null,
        startedOn: '2026-01-01',
        updatedByName: 'Tably demo',
      })
      .onConflictDoNothing();
    if (s.jobs.length)
      await db.insert(staffRates).values(
        s.jobs.map((j) => ({
          ...base,
          membershipId: s.membershipId,
          jobRoleId: role(j.role),
          rateMinor: j.rateMinor,
          validFrom: '2026-01-01',
          createdByName: 'Tably demo',
        })),
      );
  }
  return true;
}
