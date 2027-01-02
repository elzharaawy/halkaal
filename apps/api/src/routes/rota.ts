import { schema } from '@tably/db/pg';
import {
  errorResponseSchema,
  LABOUR_TARGET_PPM,
  ratesOn,
  rotaCopySchema,
  rotaPublishSchema,
  rotaShiftInputSchema,
  rotaShiftSchema,
  rotaWeekInputSchema,
  rotaWeekQuerySchema,
  rotaWeekSchema,
  tradingDay,
  uuidSchema,
  type JobRoleTone,
  type MyShift,
  type RotaShift,
  type RotaShiftInput,
  type RotaWeek,
} from '@tably/domain';
import {
  labourPpm,
  NEAR_OVERTIME_SECONDS,
  plannedSeconds,
  rotaCost,
  workweekOf,
  type PlannedShift,
} from '@tably/labour';
import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, or } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertLocationAccess, conflict } from '../authz';
import type { AccessClaims } from '../auth/claims';
import { withTenant, type Db, type Tx } from '../db';
import { forbidden, notFound } from '../errors';
import { nameOf } from '../finance/bank';
import { assertVenue } from '../head-office';
import { rotaLeave } from '../labour/leave';
import { loadSalesSummary } from '../reports/sales';

const { jobRoles, labourSettings, locations, memberships, rotaShifts, staffRates, users } = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const DAY_MS = 86_400_000;

type Place = typeof locations.$inferSelect;
type ShiftRow = typeof rotaShifts.$inferSelect;

/** `day` moved by `n` days (YYYY-MM-DD). */
export const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** The location's workweek start (0 = Sunday; Monday until labour settings say otherwise). */
export async function workweekStartOf(tx: Tx, locationId: string) {
  const [s] = await tx
    .select({ w: labourSettings.workweekStart })
    .from(labourSettings)
    .where(eq(labourSettings.locationId, locationId));
  return s?.w ?? 1;
}

/** The location's labour cost target (ppm of sales), 30% until it sets one. */
export async function targetOf(tx: Tx, locationId: string) {
  const [s] = await tx
    .select({ t: labourSettings.labourTargetPpm })
    .from(labourSettings)
    .where(eq(labourSettings.locationId, locationId));
  return s?.t ?? LABOUR_TARGET_PPM;
}

/** Published shifts of people at a location between two trading days, as the terminal shows them (never pay). */
export async function publishedShifts(
  tx: Tx,
  locationId: string,
  from: string,
  to: string,
  membershipIds?: string[],
): Promise<(MyShift & { membershipId: string })[]> {
  if (membershipIds && membershipIds.length === 0) return [];
  const rows = await tx
    .select({ s: rotaShifts, role: jobRoles.name })
    .from(rotaShifts)
    .leftJoin(jobRoles, eq(jobRoles.id, rotaShifts.jobRoleId))
    .where(
      and(
        eq(rotaShifts.locationId, locationId),
        isNotNull(rotaShifts.publishedAt),
        isNotNull(rotaShifts.membershipId),
        gte(rotaShifts.tradingDay, from),
        lte(rotaShifts.tradingDay, to),
        membershipIds ? inArray(rotaShifts.membershipId, membershipIds) : undefined,
      ),
    )
    .orderBy(asc(rotaShifts.startsAt), asc(rotaShifts.id));
  return rows.map(({ s, role }) => ({
    id: s.id,
    membershipId: s.membershipId!,
    tradingDay: s.tradingDay,
    startsAt: s.startsAt.toISOString(),
    endsAt: s.endsAt.toISOString(),
    breakMinutes: s.breakMinutes,
    jobRoleName: role,
  }));
}

/** The job roles somebody has on any of these days. */
const rolesDuring = (versions: Parameters<typeof ratesOn>[0], days: readonly string[]) => [
  ...new Set(days.flatMap((day) => ratesOn(versions, day).map((v) => v.jobRoleId))),
];

/**
 * Rotas (phase 6 slice 5): the planned week per location. `staff:schedule` plans (managers and owners); those who approve
 * time or run payroll may look. Only `payroll:run` sees costs at people's own pay rates; everyone else sees them at the
 * job roles' standard rates, so no total or change in a total gives a person's rate away.
 */
export const rotaRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const has = (c: AccessClaims, p: string) => c.perms.includes(p);
  const canPlan = (c: AccessClaims) => has(c, 'staff:schedule');
  const seeRota = async (req: FastifyRequest) => {
    await app.requireUser(req);
    if (!canPlan(req.user) && !has(req.user, 'time:approve') && !has(req.user, 'payroll:run'))
      throw forbidden('Missing permission staff:schedule', 'MISSING_PERMISSION');
  };
  const plan = app.requirePermission('staff:schedule');

  async function placeOf(tx: Tx, c: AccessClaims, locationId: string): Promise<Place> {
    const [place] = await tx.select().from(locations).where(eq(locations.id, locationId));
    if (!place) throw notFound('Location not found');
    assertLocationAccess(c, place);
    return place;
  }

  async function shiftOf(tx: Tx, c: AccessClaims, id: string) {
    const [row] = await tx.select().from(rotaShifts).where(eq(rotaShifts.id, id));
    if (!row) throw notFound('Shift not found');
    const place = await placeOf(tx, c, row.locationId);
    return { row, place };
  }

  const dayOf = (p: Place, at: Date) => tradingDay(at, p.timezone, p.dayRolloverHour);

  async function weekOf(tx: Tx, p: Place, any?: string) {
    const start = workweekOf(any ?? dayOf(p, new Date()), await workweekStartOf(tx, p.id));
    return {
      start,
      end: addDays(start, 6),
      days: [0, 1, 2, 3, 4, 5, 6].map((n) => addDays(start, n)),
    };
  }

  /** People who can be on this location's rota: active, with a PIN that works here, and the job roles they have on these days. */
  async function peopleOf(tx: Tx, p: Place, days: readonly string[]) {
    const rows = await tx
      .select({ id: memberships.id, name: users.displayName })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(
        and(
          eq(memberships.isActive, true),
          eq(users.isActive, true),
          isNotNull(memberships.pinHash),
          or(
            eq(memberships.locationId, p.id),
            and(
              isNull(memberships.locationId),
              or(isNull(memberships.businessId), eq(memberships.businessId, p.businessId)),
            ),
          ),
        ),
      );
    const rates = rows.length
      ? (
          await tx
            .select()
            .from(staffRates)
            .where(
              and(
                eq(staffRates.businessId, p.businessId),
                inArray(
                  staffRates.membershipId,
                  rows.map((r) => r.id),
                ),
              ),
            )
        ).map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }))
      : [];
    return rows.map((r) => ({
      membershipId: r.id,
      name: r.name,
      jobRoleIds: rolesDuring(
        rates.filter((x) => x.membershipId === r.id),
        days,
      ),
    }));
  }

  async function namesOf(tx: Tx, ids: string[]) {
    if (!ids.length) return new Map<string, string>();
    const rows = await tx
      .select({ id: memberships.id, name: users.displayName })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(inArray(memberships.id, ids));
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  async function rolesOfBusiness(tx: Tx, businessId: string) {
    return tx
      .select({
        id: jobRoles.id,
        name: jobRoles.name,
        tone: jobRoles.tone,
        rate: jobRoles.defaultRateMinor,
        active: jobRoles.isActive,
      })
      .from(jobRoles)
      .where(eq(jobRoles.businessId, businessId))
      .orderBy(asc(jobRoles.name));
  }

  async function shiftsOf(tx: Tx, locationId: string, from: string, to: string) {
    return tx
      .select()
      .from(rotaShifts)
      .where(
        and(
          eq(rotaShifts.locationId, locationId),
          gte(rotaShifts.tradingDay, from),
          lte(rotaShifts.tradingDay, to),
        ),
      )
      .orderBy(asc(rotaShifts.startsAt), asc(rotaShifts.id));
  }

  /**
   * Each shift's rate. With pay rates (`payroll:run`): the person's rate for the job role on the day, else the role's
   * default (open shifts too). Without: the job role's standard (default) rate for everyone, so no total, and no
   * difference between two totals, ever depends on a person's own rate.
   */
  async function plannedOf(
    tx: Tx,
    p: Place,
    rows: ShiftRow[],
    payRates: boolean,
  ): Promise<PlannedShift[]> {
    const roles = new Map((await rolesOfBusiness(tx, p.businessId)).map((r) => [r.id, r]));
    const people = payRates
      ? [...new Set(rows.map((r) => r.membershipId).filter((x): x is string => !!x))]
      : [];
    const rates = people.length
      ? (
          await tx
            .select()
            .from(staffRates)
            .where(
              and(
                eq(staffRates.businessId, p.businessId),
                inArray(staffRates.membershipId, people),
              ),
            )
        ).map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }))
      : [];
    return rows.map((r) => {
      const own =
        r.membershipId && r.jobRoleId
          ? ratesOn(
              rates.filter((x) => x.membershipId === r.membershipId),
              r.tradingDay,
            ).find((x) => x.jobRoleId === r.jobRoleId)
          : undefined;
      const role = r.jobRoleId ? roles.get(r.jobRoleId) : undefined;
      return {
        id: r.id,
        membershipId: r.membershipId,
        tradingDay: r.tradingDay,
        startsAt: r.startsAt.toISOString(),
        endsAt: r.endsAt.toISOString(),
        breakMinutes: r.breakMinutes,
        rateMinor: own?.rateMinor ?? role?.rate ?? null,
      };
    });
  }

  async function dtos(tx: Tx, p: Place, rows: ShiftRow[]): Promise<RotaShift[]> {
    // Only overtime comes from the cost here, which does not depend on the rates.
    const roles = new Map((await rolesOfBusiness(tx, p.businessId)).map((r) => [r.id, r]));
    const names = await namesOf(
      tx,
      rows.map((r) => r.membershipId).filter((x): x is string => !!x),
    );
    const cost = rotaCost(
      await plannedOf(tx, p, rows, false),
      'weekly40',
      await workweekStartOf(tx, p.id),
    );
    return rows.map((r) => {
      const role = r.jobRoleId ? roles.get(r.jobRoleId) : undefined;
      return {
        id: r.id,
        membershipId: r.membershipId,
        personName: r.membershipId ? (names.get(r.membershipId) ?? null) : null,
        jobRoleId: r.jobRoleId,
        jobRoleName: role?.name ?? null,
        tone: (role?.tone ?? 'info') as JobRoleTone,
        tradingDay: r.tradingDay,
        startsAt: r.startsAt.toISOString(),
        endsAt: r.endsAt.toISOString(),
        breakMinutes: r.breakMinutes,
        note: r.note,
        plannedSeconds: plannedSeconds({
          startsAt: r.startsAt.toISOString(),
          endsAt: r.endsAt.toISOString(),
          breakMinutes: r.breakMinutes,
        }),
        overtimeSeconds: cost.shifts.get(r.id)?.overtimeSeconds ?? 0,
        publishedAt: r.publishedAt?.toISOString() ?? null,
        changedSincePublish: !!r.publishedAt && r.updatedAt > r.publishedAt,
      };
    });
  }

  /** Forecast sales for the week: the same week last year, else the average of the four weeks before it (rollups). */
  async function forecastOf(tx: Tx, p: Place, weekStart: string, thisWeek: string) {
    const scope = (from: string, to: string) => ({
      businessId: p.businessId,
      locations: [{ id: p.id, timezone: p.timezone }],
      from,
      to,
    });
    // 364 days back is the same weekday.
    const lastYear = await loadSalesSummary(
      tx,
      scope(addDays(weekStart, -364), addDays(weekStart, -358)),
    );
    if (lastYear.totals.orders > 0)
      return { salesMinor: lastYear.totals.netSalesMinor, basis: 'last_year' as const };
    const before = weekStart < thisWeek ? weekStart : thisWeek;
    const four = await loadSalesSummary(tx, scope(addDays(before, -28), addDays(before, -1)));
    if (four.totals.orders > 0)
      return {
        salesMinor: Math.round(four.totals.netSalesMinor / 4),
        basis: 'four_weeks' as const,
      };
    return { salesMinor: null, basis: null };
  }

  /** Checks a shift as typed: the person works here and the role is theirs; no overlap with their other shifts. */
  async function checkShift(tx: Tx, p: Place, input: RotaShiftInput, exceptId?: string) {
    const day = dayOf(p, new Date(input.startsAt));
    const roles = await rolesOfBusiness(tx, p.businessId);
    if (input.jobRoleId) {
      const role = roles.find((r) => r.id === input.jobRoleId);
      if (!role) throw notFound('Job role not found');
      if (!role.active) throw conflict('That job role is archived', 'JOB_ROLE_ARCHIVED');
    }
    if (input.membershipId) {
      const person = (await peopleOf(tx, p, [day])).find(
        (x) => x.membershipId === input.membershipId,
      );
      if (!person) throw conflict('That person cannot work at this location', 'NOT_HERE');
      const away = (await rotaLeave(tx, p.businessId, [input.membershipId], day, day)).find(
        (l) => l.status === 'approved',
      );
      if (away)
        throw conflict(`${person.name} is on leave that day (${away.policyName})`, 'ON_LEAVE');
      if (
        input.jobRoleId &&
        person.jobRoleIds.length &&
        !person.jobRoleIds.includes(input.jobRoleId)
      )
        throw conflict(`${person.name} does not work as that job role`, 'NOT_THEIR_JOB_ROLE');
      const theirs = await tx
        .select({ id: rotaShifts.id, startsAt: rotaShifts.startsAt, endsAt: rotaShifts.endsAt })
        .from(rotaShifts)
        .where(
          and(
            eq(rotaShifts.membershipId, input.membershipId),
            eq(rotaShifts.businessId, p.businessId),
            gte(rotaShifts.tradingDay, addDays(day, -1)),
            lte(rotaShifts.tradingDay, addDays(day, 1)),
          ),
        );
      const s = Date.parse(input.startsAt);
      const e = Date.parse(input.endsAt);
      if (
        theirs.some((t) => t.id !== exceptId && t.startsAt.getTime() < e && s < t.endsAt.getTime())
      )
        throw conflict('That overlaps another of their shifts', 'SHIFT_OVERLAPS');
    }
    return day;
  }

  app.get(
    '/locations/:locationId/rota',
    {
      preHandler: seeRota,
      schema: {
        tags: ['staff'],
        summary:
          "A location's rota for a week: shifts, planned hours, labour cost and % of forecast sales",
        security: bearer,
        params: z.object({ locationId: uuidSchema }),
        querystring: rotaWeekQuerySchema,
        response: { 200: rotaWeekSchema, ...errors },
      },
    },
    async (req): Promise<RotaWeek> =>
      withTenant(db, req.user.org, async (tx) => {
        const c = req.user;
        const p = await placeOf(tx, c, req.params.locationId);
        const week = await weekOf(tx, p, req.query.week);
        const thisWeek = (await weekOf(tx, p)).start;
        const rows = await shiftsOf(tx, p.id, week.start, week.end);
        const shifts = await dtos(tx, p, rows);
        const payRates = has(c, 'payroll:run');
        const cost = rotaCost(
          await plannedOf(tx, p, rows, payRates),
          'weekly40',
          await workweekStartOf(tx, p.id),
        );
        const listed = await peopleOf(tx, p, week.days);
        // Everyone with a job role on a day of this week (somebody may start on the Thursday), and anyone already on
        // this week's rota.
        const people = listed.filter(
          (x) => x.jobRoleIds.length > 0 || rows.some((r) => r.membershipId === x.membershipId),
        );
        const missing = rows
          .map((r) => r.membershipId)
          .filter((m): m is string => !!m && !people.some((x) => x.membershipId === m));
        const names = await namesOf(tx, [...new Set(missing)]);
        for (const [id, name] of names) people.push({ membershipId: id, name, jobRoleIds: [] });
        const forecast = await forecastOf(tx, p, week.start, thisWeek);
        const roles = await rolesOfBusiness(tx, p.businessId);
        const personRows = people
          .map((x) => {
            const planned = cost.people.get(x.membershipId);
            const seconds = planned?.plannedSeconds ?? 0;
            return {
              ...x,
              plannedSeconds: seconds,
              overtimeFrom: planned?.overtimeFrom ?? null,
              nearOvertime: seconds >= NEAR_OVERTIME_SECONDS,
            };
          })
          .sort((a, b) => a.name.localeCompare(b.name));
        return {
          locationId: p.id,
          locationName: p.name,
          timezone: p.timezone,
          weekStart: week.start,
          weekEnd: week.end,
          days: week.days,
          canEdit: canPlan(c),
          jobRoles: roles
            .filter((r) => r.active)
            .map((r) => ({ id: r.id, name: r.name, tone: r.tone as JobRoleTone })),
          people: personRows,
          shifts,
          leave: await rotaLeave(
            tx,
            p.businessId,
            personRows.map((x) => x.membershipId),
            week.start,
            week.end,
          ),
          totals: {
            plannedSeconds: cost.plannedSeconds,
            overtimeSeconds: cost.overtimeSeconds,
            costMinor: cost.costMinor,
            unpriced: cost.unpriced,
            costBasis: payRates ? ('pay_rates' as const) : ('standard_rates' as const),
            nearOvertime: personRows.filter((x) => x.nearOvertime).length,
            unpublished: shifts.filter((s) => !s.publishedAt || s.changedSincePublish).length,
          },
          forecast,
          labourPpm: labourPpm(cost.costMinor, forecast.salesMinor),
          targetPpm: await targetOf(tx, p.id),
        };
      }),
  );

  app.post(
    '/locations/:locationId/rota-shifts',
    {
      preHandler: plan,
      schema: {
        tags: ['staff'],
        summary: 'Plan a shift (staff:schedule); no person = an open shift',
        security: bearer,
        params: z.object({ locationId: uuidSchema }),
        body: rotaShiftInputSchema,
        response: { 201: rotaShiftSchema, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        const c = req.user;
        const p = await placeOf(tx, c, req.params.locationId);
        await assertVenue(tx, p.id);
        const b = req.body;
        const day = await checkShift(tx, p, b);
        const [row] = await tx
          .insert(rotaShifts)
          .values({
            orgId: c.org,
            businessId: p.businessId,
            locationId: p.id,
            membershipId: b.membershipId,
            jobRoleId: b.jobRoleId,
            tradingDay: day,
            startsAt: new Date(b.startsAt),
            endsAt: new Date(b.endsAt),
            breakMinutes: b.breakMinutes,
            note: b.note ?? null,
            createdByName: await nameOf(tx, c.sub),
          })
          .returning();
        return (await dtos(tx, p, [row!]))[0]!;
      });
      return reply.code(201).send(out);
    },
  );

  app.put(
    '/rota-shifts/:id',
    {
      preHandler: plan,
      schema: {
        tags: ['staff'],
        summary:
          'Change a planned shift (staff:schedule); a published one shows as changed until published again',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        body: rotaShiftInputSchema,
        response: { 200: rotaShiftSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { place: p } = await shiftOf(tx, req.user, req.params.id);
        const b = req.body;
        const day = await checkShift(tx, p, b, req.params.id);
        const [row] = await tx
          .update(rotaShifts)
          .set({
            membershipId: b.membershipId,
            jobRoleId: b.jobRoleId,
            tradingDay: day,
            startsAt: new Date(b.startsAt),
            endsAt: new Date(b.endsAt),
            breakMinutes: b.breakMinutes,
            note: b.note ?? null,
            updatedAt: new Date(),
          })
          .where(eq(rotaShifts.id, req.params.id))
          .returning();
        return (await dtos(tx, p, [row!]))[0]!;
      }),
  );

  app.delete(
    '/rota-shifts/:id',
    {
      preHandler: plan,
      schema: {
        tags: ['staff'],
        summary: 'Take a shift off the rota (staff:schedule)',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        response: { 204: z.null(), ...errors },
      },
    },
    async (req, reply) => {
      await withTenant(db, req.user.org, async (tx) => {
        await shiftOf(tx, req.user, req.params.id);
        await tx.delete(rotaShifts).where(eq(rotaShifts.id, req.params.id));
      });
      return reply.code(204).send(null);
    },
  );

  app.post(
    '/locations/:locationId/rota/copy',
    {
      preHandler: plan,
      schema: {
        tags: ['staff'],
        summary: "Copy last week's shifts into an empty week (unpublished)",
        security: bearer,
        params: z.object({ locationId: uuidSchema }),
        body: rotaWeekInputSchema,
        response: { 201: rotaCopySchema, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        const c = req.user;
        const p = await placeOf(tx, c, req.params.locationId);
        await assertVenue(tx, p.id);
        const week = await weekOf(tx, p, req.body.week);
        if ((await shiftsOf(tx, p.id, week.start, week.end)).length)
          throw conflict('This week already has shifts', 'WEEK_NOT_EMPTY');
        const last = await shiftsOf(tx, p.id, addDays(week.start, -7), addDays(week.start, -1));
        if (!last.length) throw conflict('Last week has no shifts to copy', 'NOTHING_TO_COPY');
        const by = await nameOf(tx, c.sub);
        const later = (d: Date) => new Date(d.getTime() + 7 * DAY_MS);
        await tx.insert(rotaShifts).values(
          last.map((s) => ({
            orgId: c.org,
            businessId: p.businessId,
            locationId: p.id,
            membershipId: s.membershipId,
            jobRoleId: s.jobRoleId,
            // A week on in wall time: across a daylight saving change the location's clock decides.
            tradingDay: addDays(s.tradingDay, 7),
            startsAt: later(s.startsAt),
            endsAt: later(s.endsAt),
            breakMinutes: s.breakMinutes,
            note: s.note,
            createdByName: by,
          })),
        );
        return { copied: last.length };
      });
      return reply.code(201).send(out);
    },
  );

  app.post(
    '/locations/:locationId/rota/publish',
    {
      preHandler: plan,
      schema: {
        tags: ['staff'],
        summary: 'Publish a week: staff see their shifts on the terminal',
        security: bearer,
        params: z.object({ locationId: uuidSchema }),
        body: rotaWeekInputSchema,
        response: { 200: rotaPublishSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const p = await placeOf(tx, req.user, req.params.locationId);
        const week = await weekOf(tx, p, req.body.week);
        const rows = await shiftsOf(tx, p.id, week.start, week.end);
        const due = rows.filter((r) => !r.publishedAt || r.updatedAt > r.publishedAt);
        if (!due.length) return { published: 0 };
        const now = new Date();
        await tx
          .update(rotaShifts)
          .set({ publishedAt: now, updatedAt: now })
          .where(
            inArray(
              rotaShifts.id,
              due.map((r) => r.id),
            ),
          );
        return { published: due.length };
      }),
  );
};
