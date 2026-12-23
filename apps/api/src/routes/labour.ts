import { schema } from '@tably/db/pg';
import {
  LABOUR_TARGET_PPM,
  DEFAULT_LABOUR_SETTINGS,
  errorResponseSchema,
  hourlyLabel,
  jobRoleInputSchema,
  jobRolePatchSchema,
  jobRoleSchema,
  labourSettingsInputSchema,
  labourSettingsSchema,
  minimumOn,
  minimumWageInputSchema,
  overtimeWarning,
  payRuleWarning,
  rateSpans,
  ratesOn,
  staffPayRowSchema,
  staffPaySchema,
  staffProfileInputSchema,
  staffRateInputSchema,
  tradingDay,
  uuidSchema,
  type JobRole,
  type LabourSettings,
  type StaffPay,
  type UsState,
} from '@tably/domain';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertBusinessWide, assertLocationAccess, conflict, isUniqueViolation } from '../authz';
import type { AccessClaims } from '../auth/claims';
import { withTenant, type Db, type Tx } from '../db';
import { forbidden, notFound } from '../errors';
import { nameOf } from '../finance/bank';

const {
  businesses,
  jobRoles,
  labourSettings,
  locations,
  memberships,
  minimumWages,
  roles,
  staffProfiles,
  staffRates,
  users,
} = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const businessParam = z.object({ businessId: uuidSchema });
const memberParam = z.object({ businessId: uuidSchema, membershipId: uuidSchema });
const locationParam = z.object({ locationId: uuidSchema });

const canSeePay = (c: AccessClaims) => c.perms.includes('payroll:run');

/** Today's trading day at the business's first location (rates and minimums are by day). */
async function todayOf(tx: Tx, businessId: string, locationId?: string | null) {
  const [loc] = await tx
    .select({ timezone: locations.timezone, rollover: locations.dayRolloverHour })
    .from(locations)
    .where(locationId ? eq(locations.id, locationId) : eq(locations.businessId, businessId))
    .orderBy(asc(locations.name))
    .limit(1);
  return loc
    ? tradingDay(new Date(), loc.timezone, loc.rollover)
    : new Date().toISOString().slice(0, 10);
}

const toVersion = (r: typeof staffRates.$inferSelect) => ({
  ...r,
  createdAt: r.createdAt.toISOString(),
});

/**
 * Job roles, pay rates, staff profiles and each location's labour rules (phase 6 slice 1). Pay is `payroll:run`,
 * business-wide (plan §13 answer 12); job role names are readable by whoever plans or manages staff; labour rules belong
 * to the location (`location:manage`).
 */
export const labourRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const payroll = app.requirePermission('payroll:run');
  const manageLocation = app.requirePermission('location:manage');
  /** Job roles: anyone who manages staff, locations or pay. */
  const seeRoles = async (req: FastifyRequest) => {
    await app.requireUser(req);
    const p = req.user.perms;
    if (!['staff:manage', 'location:manage', 'payroll:run'].some((x) => p.includes(x)))
      throw forbidden('Missing permission staff:manage', 'MISSING_PERMISSION');
  };
  const seeSettings = async (req: FastifyRequest) => {
    await app.requireUser(req);
    const p = req.user.perms;
    if (!p.includes('location:manage') && !p.includes('payroll:run'))
      throw forbidden('Missing permission location:manage', 'MISSING_PERMISSION');
  };

  async function requireBusiness(tx: Tx, c: AccessClaims, businessId: string, wide: boolean) {
    const [biz] = await tx
      .select({ id: businesses.id })
      .from(businesses)
      .where(eq(businesses.id, businessId));
    if (!biz) throw notFound('Business not found');
    if (wide) assertBusinessWide(c, businessId);
    else if (c.bid && c.bid !== businessId)
      throw forbidden('That business is outside your access', 'OUT_OF_SCOPE');
    else if (c.lid) {
      const [loc] = await tx
        .select({ businessId: locations.businessId })
        .from(locations)
        .where(eq(locations.id, c.lid));
      if (loc?.businessId !== businessId)
        throw forbidden('That business is outside your access', 'OUT_OF_SCOPE');
    }
  }

  // ─── Job roles ───────────────────────────────────────────────────────────────

  async function jobRoleDtos(tx: Tx, c: AccessClaims, businessId: string): Promise<JobRole[]> {
    const rows = await tx
      .select()
      .from(jobRoles)
      .where(eq(jobRoles.businessId, businessId))
      .orderBy(asc(jobRoles.name));
    const versions = (
      await tx.select().from(staffRates).where(eq(staffRates.businessId, businessId))
    ).map(toVersion);
    const today = await todayOf(tx, businessId);
    const byPerson = new Map<string, typeof versions>();
    for (const v of versions)
      byPerson.set(v.membershipId, [...(byPerson.get(v.membershipId) ?? []), v]);
    const holders = new Map<string, number>();
    for (const list of byPerson.values())
      for (const r of ratesOn(list, today))
        holders.set(r.jobRoleId, (holders.get(r.jobRoleId) ?? 0) + 1);
    return rows.map((r) => ({
      id: r.id,
      businessId: r.businessId,
      name: r.name,
      defaultRateMinor: canSeePay(c) ? r.defaultRateMinor : null,
      tipped: r.tipped,
      tone: r.tone as JobRole['tone'],
      isActive: r.isActive,
      people: holders.get(r.id) ?? 0,
    }));
  }

  const nameTaken = (e: unknown) => {
    if (isUniqueViolation(e))
      throw conflict('There is already a job role with that name', 'NAME_TAKEN');
    throw e;
  };

  app.get(
    '/businesses/:businessId/job-roles',
    {
      preHandler: seeRoles,
      schema: {
        tags: ['staff'],
        summary: 'Job roles of a business (default rates only for payroll:run)',
        security: bearer,
        params: businessParam,
        response: { 200: z.object({ jobRoles: z.array(jobRoleSchema) }), ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        await requireBusiness(tx, req.user, req.params.businessId, false);
        return { jobRoles: await jobRoleDtos(tx, req.user, req.params.businessId) };
      }),
  );

  app.post(
    '/businesses/:businessId/job-roles',
    {
      preHandler: payroll,
      schema: {
        tags: ['staff'],
        summary: 'Add a job role with its default rate',
        security: bearer,
        params: businessParam,
        body: jobRoleInputSchema,
        response: { 201: jobRoleSchema, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        await requireBusiness(tx, req.user, businessId, true);
        const [row] = await tx
          .insert(jobRoles)
          .values({ ...req.body, orgId: req.user.org, businessId })
          .returning({ id: jobRoles.id })
          .catch(nameTaken);
        return (await jobRoleDtos(tx, req.user, businessId)).find((r) => r.id === row!.id)!;
      });
      return reply.code(201).send(out);
    },
  );

  app.patch(
    '/job-roles/:id',
    {
      preHandler: payroll,
      schema: {
        tags: ['staff'],
        summary: 'Rename, re-rate, recolour or archive a job role (people keep their own rates)',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        body: jobRolePatchSchema,
        response: { 200: jobRoleSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const [row] = await tx.select().from(jobRoles).where(eq(jobRoles.id, req.params.id));
        if (!row) throw notFound('Job role not found');
        await requireBusiness(tx, req.user, row.businessId, true);
        const set = Object.fromEntries(Object.entries(req.body).filter(([, v]) => v !== undefined));
        if (Object.keys(set).length)
          await tx
            .update(jobRoles)
            .set({ ...set, updatedAt: new Date() })
            .where(eq(jobRoles.id, row.id))
            .catch(nameTaken);
        return (await jobRoleDtos(tx, req.user, row.businessId)).find((r) => r.id === row.id)!;
      }),
  );

  // ─── Staff pay ───────────────────────────────────────────────────────────────

  /** A member of the business: business-wide in it, at one of its locations, or org-wide. */
  async function memberOf(tx: Tx, businessId: string, membershipId: string) {
    const [m] = await tx
      .select({
        id: memberships.id,
        name: users.displayName,
        roleName: roles.name,
        businessId: memberships.businessId,
        locationId: memberships.locationId,
        locationBusinessId: locations.businessId,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .innerJoin(roles, eq(roles.id, memberships.roleId))
      .leftJoin(locations, eq(locations.id, memberships.locationId))
      .where(eq(memberships.id, membershipId));
    const inBusiness =
      m &&
      (m.businessId === businessId ||
        m.locationBusinessId === businessId ||
        (m.businessId === null && m.locationId === null));
    if (!inBusiness) throw notFound('Staff member not found');
    return m;
  }

  async function payOf(tx: Tx, businessId: string, membershipId: string): Promise<StaffPay> {
    const m = await memberOf(tx, businessId, membershipId);
    const [p] = await tx
      .select({ profile: staffProfiles, homeName: locations.name })
      .from(staffProfiles)
      .leftJoin(locations, eq(locations.id, staffProfiles.homeLocationId))
      .where(eq(staffProfiles.membershipId, membershipId));
    const homeLocationId = p?.profile.homeLocationId ?? m.locationId ?? null;
    const today = await todayOf(tx, businessId, homeLocationId);
    const roleRows = await tx.select().from(jobRoles).where(eq(jobRoles.businessId, businessId));
    const role = new Map(roleRows.map((r) => [r.id, r]));
    const versions = (
      await tx
        .select()
        .from(staffRates)
        .where(
          and(eq(staffRates.membershipId, membershipId), eq(staffRates.businessId, businessId)),
        )
    ).map(toVersion);
    const current = ratesOn(versions, today).sort((x, y) =>
      (role.get(x.jobRoleId)?.name ?? '').localeCompare(role.get(y.jobRoleId)?.name ?? ''),
    );
    const warnings: string[] = [];
    if (homeLocationId) {
      const [settings] = await tx
        .select({ state: labourSettings.state })
        .from(labourSettings)
        .where(eq(labourSettings.locationId, homeLocationId));
      for (const w of [
        overtimeWarning(settings?.state ?? null),
        payRuleWarning(settings?.state ?? null),
      ])
        if (w) warnings.push(w);
      const wages = await tx
        .select()
        .from(minimumWages)
        .where(eq(minimumWages.locationId, homeLocationId));
      const min = minimumOn(wages, today);
      if (min)
        for (const r of current) {
          const tipped = role.get(r.jobRoleId)?.tipped ?? false;
          const floor = tipped ? min.tippedMinimumMinor : min.minimumMinor;
          if (r.rateMinor < floor)
            warnings.push(
              `${role.get(r.jobRoleId)?.name ?? 'A job role'} pays ${hourlyLabel(r.rateMinor)}, under the ${tipped ? 'tipped ' : ''}minimum of ${hourlyLabel(floor)} at this location.`,
            );
        }
    }
    const defaultJobRoleId = p?.profile.defaultJobRoleId ?? null;
    return {
      membershipId,
      name: m.name,
      roleName: m.roleName,
      businessId,
      today,
      profile: {
        employmentType: (p?.profile.employmentType ??
          'hourly') as StaffPay['profile']['employmentType'],
        exempt: p?.profile.exempt ?? false,
        salaryMinor: p?.profile.salaryMinor ?? null,
        homeLocationId,
        homeLocationName: p?.homeName ?? null,
        defaultJobRoleId,
        startedOn: p?.profile.startedOn ?? null,
        endedOn: p?.profile.endedOn ?? null,
        payrollId: p?.profile.payrollId ?? null,
      },
      current: current
        .map((r) => ({
          jobRoleId: r.jobRoleId,
          jobRoleName: role.get(r.jobRoleId)?.name ?? '',
          tipped: role.get(r.jobRoleId)?.tipped ?? false,
          rateMinor: r.rateMinor,
          since: r.validFrom,
          isDefault: r.jobRoleId === defaultJobRoleId,
        }))
        .sort(
          (a, b) =>
            Number(b.isDefault) - Number(a.isDefault) || a.jobRoleName.localeCompare(b.jobRoleName),
        ),
      history: rateSpans(versions)
        .reverse()
        .map((r) => ({
          id: r.id,
          jobRoleId: r.jobRoleId,
          jobRoleName: role.get(r.jobRoleId)?.name ?? '',
          rateMinor: r.rateMinor,
          validFrom: r.validFrom,
          validTo: r.validTo,
          active: r.active,
          createdByName: r.createdByName,
        })),
      warnings,
    };
  }

  app.get(
    '/businesses/:businessId/staff-pay',
    {
      preHandler: payroll,
      schema: {
        tags: ['staff'],
        summary: "Everyone's employment type, job roles and today's rates, for the staff list",
        security: bearer,
        params: businessParam,
        response: { 200: z.object({ staff: z.array(staffPayRowSchema) }), ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        await requireBusiness(tx, req.user, businessId, true);
        const today = await todayOf(tx, businessId);
        const profiles = await tx
          .select()
          .from(staffProfiles)
          .where(eq(staffProfiles.businessId, businessId));
        const versions = (
          await tx.select().from(staffRates).where(eq(staffRates.businessId, businessId))
        ).map(toVersion);
        const names = new Map(
          (
            await tx
              .select({ id: jobRoles.id, name: jobRoles.name })
              .from(jobRoles)
              .where(eq(jobRoles.businessId, businessId))
          ).map((r) => [r.id, r.name]),
        );
        const ids = [
          ...new Set([
            ...profiles.map((p) => p.membershipId),
            ...versions.map((v) => v.membershipId),
          ]),
        ];
        return {
          staff: ids.map((id) => {
            const p = profiles.find((x) => x.membershipId === id);
            return {
              membershipId: id,
              employmentType: (p?.employmentType ?? 'hourly') as 'hourly' | 'salaried',
              salaryMinor: p?.salaryMinor ?? null,
              jobRoles: ratesOn(
                versions.filter((v) => v.membershipId === id),
                today,
              ).map((r) => ({ name: names.get(r.jobRoleId) ?? '', rateMinor: r.rateMinor })),
              startedOn: p?.startedOn ?? null,
              endedOn: p?.endedOn ?? null,
            };
          }),
        };
      }),
  );

  app.get(
    '/businesses/:businessId/staff/:membershipId/pay',
    {
      preHandler: payroll,
      schema: {
        tags: ['staff'],
        summary: "A person's employment, job roles, today's rates and their history",
        security: bearer,
        params: memberParam,
        response: { 200: staffPaySchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        await requireBusiness(tx, req.user, req.params.businessId, true);
        return payOf(tx, req.params.businessId, req.params.membershipId);
      }),
  );

  app.put(
    '/businesses/:businessId/staff/:membershipId/profile',
    {
      preHandler: payroll,
      schema: {
        tags: ['staff'],
        summary: 'Set employment type, salary, home location, dates and payroll id (never an SSN)',
        security: bearer,
        params: memberParam,
        body: staffProfileInputSchema,
        response: { 200: staffPaySchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId, membershipId } = req.params;
        await requireBusiness(tx, req.user, businessId, true);
        await memberOf(tx, businessId, membershipId);
        const b = req.body;
        if (b.homeLocationId) {
          const [loc] = await tx
            .select({ businessId: locations.businessId })
            .from(locations)
            .where(eq(locations.id, b.homeLocationId));
          if (loc?.businessId !== businessId) throw notFound('Location not found');
        }
        if (b.defaultJobRoleId) {
          const [r] = await tx
            .select({ businessId: jobRoles.businessId })
            .from(jobRoles)
            .where(eq(jobRoles.id, b.defaultJobRoleId));
          if (r?.businessId !== businessId) throw notFound('Job role not found');
        }
        const values = {
          employmentType: b.employmentType,
          exempt: b.exempt,
          salaryMinor: b.salaryMinor,
          homeLocationId: b.homeLocationId,
          defaultJobRoleId: b.defaultJobRoleId,
          startedOn: b.startedOn,
          endedOn: b.endedOn,
          payrollId: b.payrollId || null,
          updatedByName: await nameOf(tx, req.user.sub),
          updatedAt: new Date(),
        };
        const [existing] = await tx
          .select({ businessId: staffProfiles.businessId })
          .from(staffProfiles)
          .where(eq(staffProfiles.membershipId, membershipId));
        if (existing && existing.businessId !== businessId)
          throw conflict('This person is employed by another business', 'OTHER_BUSINESS');
        await tx
          .insert(staffProfiles)
          .values({ ...values, membershipId, orgId: req.user.org, businessId })
          .onConflictDoUpdate({ target: staffProfiles.membershipId, set: values });
        return payOf(tx, businessId, membershipId);
      }),
  );

  app.post(
    '/businesses/:businessId/staff/:membershipId/rates',
    {
      preHandler: payroll,
      schema: {
        tags: ['staff'],
        summary:
          'Give a person a job role at a rate from a day on, change the rate, or take the role away',
        security: bearer,
        params: memberParam,
        body: staffRateInputSchema,
        response: { 201: staffPaySchema, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        const { businessId, membershipId } = req.params;
        await requireBusiness(tx, req.user, businessId, true);
        await memberOf(tx, businessId, membershipId);
        const [role] = await tx
          .select()
          .from(jobRoles)
          .where(and(eq(jobRoles.id, req.body.jobRoleId), eq(jobRoles.businessId, businessId)));
        if (!role) throw notFound('Job role not found');
        if (!role.isActive && req.body.active)
          throw conflict('That job role is archived', 'JOB_ROLE_ARCHIVED');
        await tx.insert(staffRates).values({
          orgId: req.user.org,
          businessId,
          membershipId,
          jobRoleId: role.id,
          rateMinor: req.body.rateMinor,
          validFrom: req.body.validFrom,
          active: req.body.active,
          createdByName: await nameOf(tx, req.user.sub),
        });
        return payOf(tx, businessId, membershipId);
      });
      return reply.code(201).send(out);
    },
  );

  // ─── Labour settings ─────────────────────────────────────────────────────────

  async function placeOf(tx: Tx, c: AccessClaims, locationId: string) {
    const [loc] = await tx.select().from(locations).where(eq(locations.id, locationId));
    if (!loc) throw notFound('Location not found');
    assertLocationAccess(c, loc);
    return loc;
  }

  async function settingsOf(tx: Tx, loc: typeof locations.$inferSelect): Promise<LabourSettings> {
    const [row] = await tx
      .select()
      .from(labourSettings)
      .where(eq(labourSettings.locationId, loc.id));
    const wages = await tx
      .select()
      .from(minimumWages)
      .where(eq(minimumWages.locationId, loc.id))
      .orderBy(sql`${minimumWages.validFrom} desc`, sql`${minimumWages.createdAt} desc`);
    const list = wages.map((w) => ({
      id: w.id,
      validFrom: w.validFrom,
      minimumMinor: w.minimumMinor,
      tippedMinimumMinor: w.tippedMinimumMinor,
      createdByName: w.createdByName,
    }));
    const state = (row?.state ?? null) as UsState | null;
    return {
      locationId: loc.id,
      locationName: loc.name,
      state,
      workweekStart: row?.workweekStart ?? DEFAULT_LABOUR_SETTINGS.workweekStart,
      overtimeRule: (row?.overtimeRule ?? 'weekly40') as LabourSettings['overtimeRule'],
      roundingMinutes: row?.roundingMinutes ?? 0,
      autoBreakMinutes: row?.autoBreakMinutes ?? null,
      autoBreakAfterMinutes: row?.autoBreakAfterMinutes ?? null,
      labourTargetPpm: row?.labourTargetPpm ?? LABOUR_TARGET_PPM,
      saved: Boolean(row),
      updatedByName: row?.updatedByName ?? null,
      warning: overtimeWarning(state),
      payRuleWarning: payRuleWarning(state),
      minimumWages: list,
      currentMinimum: minimumOn(list, tradingDay(new Date(), loc.timezone, loc.dayRolloverHour)),
    };
  }

  app.get(
    '/locations/:locationId/labour-settings',
    {
      preHandler: seeSettings,
      schema: {
        tags: ['staff'],
        summary: "A location's labour rules and minimum wages, with any overtime warning",
        security: bearer,
        params: locationParam,
        response: { 200: labourSettingsSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) =>
        settingsOf(tx, await placeOf(tx, req.user, req.params.locationId)),
      ),
  );

  app.put(
    '/locations/:locationId/labour-settings',
    {
      preHandler: manageLocation,
      schema: {
        tags: ['staff'],
        summary: "Set a location's state, work week, overtime rule, rounding and automatic break",
        security: bearer,
        params: locationParam,
        body: labourSettingsInputSchema,
        response: { 200: labourSettingsSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await placeOf(tx, req.user, req.params.locationId);
        const { labourTargetPpm, ...rest } = req.body;
        const values = {
          ...rest,
          // Left out: unchanged (a new row starts at the default).
          ...(labourTargetPpm === undefined ? {} : { labourTargetPpm }),
          updatedByName: await nameOf(tx, req.user.sub),
          updatedAt: new Date(),
        };
        await tx
          .insert(labourSettings)
          .values({
            ...values,
            locationId: loc.id,
            orgId: req.user.org,
            businessId: loc.businessId,
          })
          .onConflictDoUpdate({ target: labourSettings.locationId, set: values });
        return settingsOf(tx, loc);
      }),
  );

  app.post(
    '/locations/:locationId/minimum-wages',
    {
      preHandler: manageLocation,
      schema: {
        tags: ['staff'],
        summary: 'Add the minimum wage that applies at a location from a day on',
        security: bearer,
        params: locationParam,
        body: minimumWageInputSchema,
        response: { 201: labourSettingsSchema, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        const loc = await placeOf(tx, req.user, req.params.locationId);
        await tx.insert(minimumWages).values({
          ...req.body,
          orgId: req.user.org,
          locationId: loc.id,
          createdByName: await nameOf(tx, req.user.sub),
        });
        return settingsOf(tx, loc);
      });
      return reply.code(201).send(out);
    },
  );
};
