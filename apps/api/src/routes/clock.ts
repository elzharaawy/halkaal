import { schema } from '@tably/db/pg';
import {
  breakInputSchema,
  clockInInputSchema,
  clockStateSchema,
  errorResponseSchema,
  onNowSchema,
  ratesOn,
  tradingDay,
  uuidSchema,
  type ClockState,
  type OnNow,
  type TimeEntryView,
} from '@tably/domain';
import {
  breakSeconds,
  CHECK_LABEL,
  checks,
  workedSeconds,
  workweekOf,
  type BreakPolicy,
} from '@tably/labour';
import { and, asc, desc, eq, inArray, isNull, lt } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertLocationAccess, conflict, isUniqueViolation } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { forbidden, notFound } from '../errors';
import { assertVenue } from '../head-office';
import { assertNotRelayOwned } from '../relay/owned';
import { addDays, publishedShifts, workweekStartOf } from './rota';
import { lockedFrom } from './timesheets';

const {
  jobRoles,
  labourSettings,
  locations,
  memberships,
  staffProfiles,
  staffRates,
  timeBreaks,
  timeEntries,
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

type EntryRow = typeof timeEntries.$inferSelect;
type BreakRow = typeof timeBreaks.$inferSelect;

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const forLabour = (e: EntryRow, bs: BreakRow[]) => ({
  clockedInAt: e.clockedInAt.toISOString(),
  clockedOutAt: iso(e.clockedOutAt),
  breaks: bs.map((b) => ({
    startedAt: b.startedAt.toISOString(),
    endedAt: iso(b.endedAt),
    paid: b.paid,
  })),
});

/** The location's automatic break, if it has one. */
export async function policyOf(tx: Tx, locationId: string): Promise<BreakPolicy> {
  const [s] = await tx
    .select({ m: labourSettings.autoBreakMinutes, after: labourSettings.autoBreakAfterMinutes })
    .from(labourSettings)
    .where(eq(labourSettings.locationId, locationId));
  return { autoBreakMinutes: s?.m ?? null, autoBreakAfterMinutes: s?.after ?? null };
}

/** The person's job roles today (names only: the terminal never sees pay). */
export async function rolesOf(tx: Tx, businessId: string, membershipId: string, today: string) {
  const versions = (
    await tx
      .select()
      .from(staffRates)
      .where(and(eq(staffRates.membershipId, membershipId), eq(staffRates.businessId, businessId)))
  ).map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
  const current = ratesOn(versions, today);
  if (current.length === 0) return [];
  const [profile] = await tx
    .select({ def: staffProfiles.defaultJobRoleId })
    .from(staffProfiles)
    .where(eq(staffProfiles.membershipId, membershipId));
  const rows = await tx
    .select({ id: jobRoles.id, name: jobRoles.name, active: jobRoles.isActive })
    .from(jobRoles)
    .where(
      inArray(
        jobRoles.id,
        current.map((c) => c.jobRoleId),
      ),
    );
  return rows
    .filter((r) => r.active)
    .map((r) => ({ id: r.id, name: r.name, isDefault: r.id === profile?.def }))
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name));
}

/** Entries with their breaks and job role names, in the shape the terminal and HQ show. */
export async function entryViews(tx: Tx, rows: EntryRow[], policy: BreakPolicy, now = new Date()) {
  const ids = rows.map((r) => r.id);
  const bs = ids.length
    ? await tx
        .select()
        .from(timeBreaks)
        .where(inArray(timeBreaks.entryId, ids))
        .orderBy(asc(timeBreaks.startedAt))
    : [];
  const roleIds = [...new Set(rows.map((r) => r.jobRoleId).filter((x): x is string => !!x))];
  const names = new Map(
    roleIds.length
      ? (
          await tx
            .select({ id: jobRoles.id, name: jobRoles.name })
            .from(jobRoles)
            .where(inArray(jobRoles.id, roleIds))
        ).map((r) => [r.id, r.name])
      : [],
  );
  const at = now.toISOString();
  return rows.map((r) => {
    const mine = bs.filter((b) => b.entryId === r.id);
    const e = forLabour(r, mine);
    const view: TimeEntryView = {
      entryId: r.id,
      jobRoleId: r.jobRoleId,
      jobRoleName: r.jobRoleId ? (names.get(r.jobRoleId) ?? null) : null,
      clockedInAt: e.clockedInAt,
      clockedOutAt: e.clockedOutAt,
      onBreakSince: iso(mine.find((b) => !b.endedAt)?.startedAt ?? null),
      workedSeconds: workedSeconds(e, at, policy),
      breakSeconds: breakSeconds(e, at),
    };
    return { view, entry: e };
  });
}

/**
 * Clock in and out on the terminal (phase 6 slice 2): a staff token signed in on the location's own terminal (plan §13
 * answer 5) clocks itself in as one of its job roles, takes breaks and clocks out. HQ sees who is on now. On a Relay
 * location the Relay owns clock events (slice 3), so the cloud refuses them (409 RELAY_OWNED).
 */
export const clockRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  /** A person signed in with their PIN on a terminal: the clock is theirs, at that terminal's location. */
  const staffOnTerminal = async (req: FastifyRequest) => {
    await app.requireAuth(req);
    if (req.user.typ !== 'staff' || !req.user.lid || !req.user.did)
      throw forbidden('Clock in on the location’s terminal', 'NOT_ON_TERMINAL');
  };
  const seeOnNow = async (req: FastifyRequest) => {
    await app.requireUser(req);
    const p = req.user.perms;
    if (!['location:manage', 'staff:manage', 'payroll:run'].some((x) => p.includes(x)))
      throw forbidden('Missing permission location:manage', 'MISSING_PERMISSION');
  };

  async function placeOf(tx: Tx, locationId: string) {
    const [loc] = await tx.select().from(locations).where(eq(locations.id, locationId));
    if (!loc) throw notFound('Location not found');
    return { ...loc, today: tradingDay(new Date(), loc.timezone, loc.dayRolloverHour) };
  }

  async function stateOf(tx: Tx, membershipId: string, locationId: string): Promise<ClockState> {
    const place = await placeOf(tx, locationId);
    const policy = await policyOf(tx, locationId);
    const [open] = await tx
      .select()
      .from(timeEntries)
      .where(and(eq(timeEntries.membershipId, membershipId), isNull(timeEntries.clockedOutAt)));
    const today = await tx
      .select()
      .from(timeEntries)
      .where(
        and(
          eq(timeEntries.membershipId, membershipId),
          eq(timeEntries.locationId, locationId),
          eq(timeEntries.tradingDay, place.today),
        ),
      )
      .orderBy(asc(timeEntries.clockedInAt));
    const views = await entryViews(tx, today, policy);
    const [openView] = open ? await entryViews(tx, [open], policy) : [];
    const weekStart = workweekOf(place.today, await workweekStartOf(tx, locationId));
    const week = await publishedShifts(tx, locationId, weekStart, addDays(weekStart, 6), [
      membershipId,
    ]);
    return {
      membershipId,
      jobRoles: await rolesOf(tx, place.businessId, membershipId, place.today),
      open: openView?.view ?? null,
      today: views.map((v) => v.view),
      tradingDay: place.today,
      week: week.map(({ membershipId: _, ...s }) => s),
    };
  }

  /** The open entry of the person, locked; 409 when there is none. */
  async function openEntry(tx: Tx, membershipId: string) {
    const [row] = await tx
      .select()
      .from(timeEntries)
      .where(and(eq(timeEntries.membershipId, membershipId), isNull(timeEntries.clockedOutAt)))
      .for('update');
    if (!row) throw conflict('You are not clocked in', 'NOT_CLOCKED_IN');
    return row;
  }

  const writable = async (tx: Tx, locationId: string) => {
    await assertVenue(tx, locationId);
    await assertNotRelayOwned(tx, locationId);
  };

  app.get(
    '/terminal/clock',
    {
      preHandler: staffOnTerminal,
      schema: {
        tags: ['terminal'],
        summary: 'The signed-in person’s clock: job roles, the open entry, today’s entries',
        security: bearer,
        response: { 200: clockStateSchema, ...errors },
      },
    },
    async (req) => withTenant(db, req.user.org, (tx) => stateOf(tx, req.user.mid, req.user.lid!)),
  );

  app.post(
    '/terminal/clock-in',
    {
      preHandler: staffOnTerminal,
      schema: {
        tags: ['terminal'],
        summary: 'Clock in as one of your job roles',
        security: bearer,
        body: clockInInputSchema,
        response: { 201: clockStateSchema, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        const c = req.user;
        const place = await placeOf(tx, c.lid!);
        await writable(tx, place.id);
        const roles = await rolesOf(tx, place.businessId, c.mid, place.today);
        const { jobRoleId } = req.body;
        if (jobRoleId ? !roles.some((r) => r.id === jobRoleId) : roles.length > 0)
          throw conflict(
            roles.length ? 'Choose one of your job roles' : 'That is not one of your job roles',
            'NOT_YOUR_JOB_ROLE',
          );
        await tx
          .insert(timeEntries)
          .values({
            ...(req.body.id ? { id: req.body.id } : {}),
            orgId: c.org,
            businessId: place.businessId,
            locationId: place.id,
            membershipId: c.mid,
            jobRoleId,
            tradingDay: place.today,
            clockedInAt: new Date(),
            source: 'terminal',
            deviceId: c.did ?? null,
          })
          .catch((e: unknown) => {
            if (isUniqueViolation(e))
              throw conflict('You are already clocked in', 'ALREADY_CLOCKED_IN');
            throw lockedFrom(e) ?? e;
          });
        return stateOf(tx, c.mid, place.id);
      });
      return reply.code(201).send(out);
    },
  );

  app.post(
    '/terminal/clock-out',
    {
      preHandler: staffOnTerminal,
      schema: {
        tags: ['terminal'],
        summary: 'Clock out (a break still going ends now)',
        security: bearer,
        response: { 200: clockStateSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const c = req.user;
        const entry = await openEntry(tx, c.mid);
        await writable(tx, entry.locationId);
        const now = new Date();
        await tx
          .update(timeBreaks)
          .set({ endedAt: now })
          .where(and(eq(timeBreaks.entryId, entry.id), isNull(timeBreaks.endedAt)));
        await tx.update(timeEntries).set({ clockedOutAt: now }).where(eq(timeEntries.id, entry.id));
        return stateOf(tx, c.mid, c.lid!);
      }),
  );

  app.post(
    '/terminal/break-start',
    {
      preHandler: staffOnTerminal,
      schema: {
        tags: ['terminal'],
        summary: 'Start a break (unpaid unless said otherwise)',
        security: bearer,
        body: breakInputSchema,
        response: { 200: clockStateSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const c = req.user;
        const entry = await openEntry(tx, c.mid);
        await writable(tx, entry.locationId);
        await tx
          .insert(timeBreaks)
          .values({ orgId: c.org, entryId: entry.id, startedAt: new Date(), paid: req.body.paid })
          .catch((e: unknown) => {
            if (isUniqueViolation(e)) throw conflict('You are already on a break', 'ON_BREAK');
            throw e;
          });
        return stateOf(tx, c.mid, c.lid!);
      }),
  );

  app.post(
    '/terminal/break-end',
    {
      preHandler: staffOnTerminal,
      schema: {
        tags: ['terminal'],
        summary: 'End the break going on now',
        security: bearer,
        response: { 200: clockStateSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const c = req.user;
        const entry = await openEntry(tx, c.mid);
        await writable(tx, entry.locationId);
        const ended = await tx
          .update(timeBreaks)
          .set({ endedAt: new Date() })
          .where(and(eq(timeBreaks.entryId, entry.id), isNull(timeBreaks.endedAt)))
          .returning({ id: timeBreaks.id });
        if (ended.length === 0) throw conflict('You are not on a break', 'NOT_ON_BREAK');
        return stateOf(tx, c.mid, c.lid!);
      }),
  );

  app.get(
    '/locations/:locationId/on-now',
    {
      preHandler: seeOnNow,
      schema: {
        tags: ['staff'],
        summary: 'Who is clocked in at a location now, and who worked this trading day',
        security: bearer,
        params: z.object({ locationId: uuidSchema }),
        response: { 200: onNowSchema, ...errors },
      },
    },
    async (req): Promise<OnNow> =>
      withTenant(db, req.user.org, async (tx) => {
        const place = await placeOf(tx, req.params.locationId);
        assertLocationAccess(req.user, place);
        const policy = await policyOf(tx, place.id);
        const rows = await tx
          .select({ e: timeEntries, name: users.displayName })
          .from(timeEntries)
          .innerJoin(memberships, eq(memberships.id, timeEntries.membershipId))
          .innerJoin(users, eq(users.id, memberships.userId))
          .where(eq(timeEntries.locationId, place.id))
          .orderBy(desc(timeEntries.clockedInAt))
          .limit(500);
        // Everyone still clocked in, whatever day they started, and everything of today.
        const shown = rows.filter((r) => !r.e.clockedOutAt || r.e.tradingDay === place.today);
        const views = await entryViews(
          tx,
          shown.map((r) => r.e),
          policy,
        );
        const people: OnNow['people'] = [];
        for (const [i, { view, entry }] of views.entries()) {
          const r = shown[i]!;
          const [prev] = await tx
            .select()
            .from(timeEntries)
            .where(
              and(
                eq(timeEntries.membershipId, r.e.membershipId),
                lt(timeEntries.clockedInAt, r.e.clockedInAt),
              ),
            )
            .orderBy(desc(timeEntries.clockedInAt))
            .limit(1);
          const previous = prev ? forLabour(prev, []) : null;
          people.push({
            ...view,
            membershipId: r.e.membershipId,
            name: r.name,
            checks: checks(entry, new Date().toISOString(), { previous, policy }).map(
              (k) => CHECK_LABEL[k],
            ),
          });
        }
        people.sort(
          (a, b) =>
            Number(a.clockedOutAt !== null) - Number(b.clockedOutAt !== null) ||
            a.name.localeCompare(b.name),
        );
        return { locationId: place.id, tradingDay: place.today, people };
      }),
  );
};
