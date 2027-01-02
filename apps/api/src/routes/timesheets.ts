import { schema } from '@tably/db/pg';
import {
  approveTimesheetsSchema,
  errorResponseSchema,
  newId,
  overtimeWarning,
  payPeriodInputSchema,
  payPeriodListSchema,
  payPeriodSchema,
  payRuleWarning,
  personTimesheetSchema,
  ratesOn,
  rejectTimeChangeSchema,
  timeChangeInputSchema,
  timeChangeResultSchema,
  timeChangeSchema,
  timesheetsQuerySchema,
  timesheetsSchema,
  tradingDay,
  uuidSchema,
  type PayPeriod,
  type PersonTimesheet,
  type TimeChange,
  type TimeChangeInput,
  type TimeSnapshot,
  type TimesheetEntry,
  type TimesheetRow,
  type Timesheets,
  type UsState,
} from '@tably/domain';
import {
  breakSeconds,
  CHECK_LABEL,
  checks,
  grossEstimate,
  plannedSeconds,
  roundEntry,
  splitOvertime,
  workedSeconds,
  workweekOf,
  type BreakPolicy,
  type Split,
} from '@tably/labour';
import { and, asc, desc, eq, gte, inArray, lte, ne, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertBusinessExists, assertBusinessWide, assertLocationAccess, conflict } from '../authz';
import type { AccessClaims } from '../auth/claims';
import { withTenant, type Db, type Tx } from '../db';
import { AppError, forbidden, notFound } from '../errors';
import { nameOf, tipsForPayroll } from '../finance/bank';
import type { LedgerService } from '../ledger/ledger-service';
import { applyContextFor } from '../relay/apply';
import { replay } from '../relay/quarantine';
import { publishedShifts } from './rota';

const {
  jobRoles,
  labourSettings,
  locations,
  memberships,
  payPeriods,
  staffRates,
  syncQuarantine,
  timeBreaks,
  timeEntries,
  timeEntryChanges,
  timesheetApprovals,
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
const iso = (d: Date | null) => (d ? d.toISOString() : null);

type EntryRow = typeof timeEntries.$inferSelect;
type BreakRow = typeof timeBreaks.$inferSelect;
type PeriodRow = typeof payPeriods.$inferSelect;
type ChangeRow = typeof timeEntryChanges.$inferSelect;
type Place = typeof locations.$inferSelect;

const periodDto = (p: PeriodRow): PayPeriod => ({
  id: p.id,
  businessId: p.businessId,
  startsOn: p.startsOn,
  endsOn: p.endsOn,
  payDate: p.payDate,
  status: p.status as PayPeriod['status'],
  approvedAt: iso(p.approvedAt),
  approvedByName: p.approvedByName,
});

/** A location's labour rules as the hours maths needs them. */
export async function labourSettingsOf(tx: Tx, locationId: string) {
  const [s] = await tx
    .select()
    .from(labourSettings)
    .where(eq(labourSettings.locationId, locationId));
  const policy: BreakPolicy = {
    autoBreakMinutes: s?.autoBreakMinutes ?? null,
    autoBreakAfterMinutes: s?.autoBreakAfterMinutes ?? null,
  };
  return {
    policy,
    rule: (s?.overtimeRule ?? 'weekly40') as 'weekly40',
    workweekStart: s?.workweekStart ?? 1,
    rounding: s?.roundingMinutes ?? 0,
    state: (s?.state ?? null) as UsState | null,
  };
}

/**
 * Everyone's clocked time at a location in a pay period: worked seconds, the overtime split over whole workweeks at
 * every location of the business, and (when `pay`) the gross estimate at their rates. Timesheets and pay runs share it.
 */
export async function timeSheetOf(
  tx: Tx,
  place: Place,
  period: PeriodRow,
  pay: boolean,
  only?: string,
) {
  const settings = await labourSettingsOf(tx, place.id);
  const now = new Date().toISOString();
  const here = await tx
    .select()
    .from(timeEntries)
    .where(
      and(
        eq(timeEntries.locationId, place.id),
        gte(timeEntries.tradingDay, period.startsOn),
        lte(timeEntries.tradingDay, period.endsOn),
        only ? eq(timeEntries.membershipId, only) : undefined,
      ),
    )
    .orderBy(asc(timeEntries.clockedInAt));
  const people = [...new Set(here.map((e) => e.membershipId))];
  // The whole workweeks: from the start of the week holding the period's first day, at every location of the business.
  const weekStart = workweekOf(period.startsOn, settings.workweekStart);
  const all = people.length
    ? await tx
        .select()
        .from(timeEntries)
        .where(
          and(
            eq(timeEntries.businessId, place.businessId),
            inArray(timeEntries.membershipId, people),
            gte(timeEntries.tradingDay, weekStart),
            lte(timeEntries.tradingDay, period.endsOn),
          ),
        )
        .orderBy(asc(timeEntries.clockedInAt))
    : [];
  const bs = all.length
    ? await tx
        .select()
        .from(timeBreaks)
        .where(
          inArray(
            timeBreaks.entryId,
            all.map((e) => e.id),
          ),
        )
    : [];
  const worked = new Map<string, number>();
  for (const e of all) {
    const s = snapshotOf(e, bs);
    worked.set(e.id, workedSeconds(roundEntry(s, settings.rounding), now, settings.policy));
  }
  const splits = new Map<string, Split>();
  for (const mid of people) {
    const mine = all.filter((e) => e.membershipId === mid);
    const split = splitOvertime(
      mine.map((e) => ({
        id: e.id,
        tradingDay: e.tradingDay,
        clockedInAt: e.clockedInAt.toISOString(),
        workedSeconds: worked.get(e.id) ?? 0,
      })),
      settings.rule,
      settings.workweekStart,
    );
    for (const [id, s] of split) splits.set(id, s);
  }
  const rates = people.length
    ? (
        await tx
          .select()
          .from(staffRates)
          .where(
            and(
              eq(staffRates.businessId, place.businessId),
              inArray(staffRates.membershipId, people),
            ),
          )
      ).map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }))
    : [];
  const grossOf = (e: EntryRow): number | null => {
    if (!e.jobRoleId) return null;
    const rate = ratesOn(
      rates.filter((r) => r.membershipId === e.membershipId),
      e.tradingDay,
    ).find((r) => r.jobRoleId === e.jobRoleId);
    return rate ? grossEstimate(splits.get(e.id)!, rate.rateMinor) : null;
  };
  const previousOf = (e: EntryRow) => {
    const prev = all
      .filter((x) => x.membershipId === e.membershipId && x.clockedInAt < e.clockedInAt)
      .at(-1);
    return prev ? snapshotOf(prev, []) : null;
  };
  const entries = here.map((e) => {
    const snap = snapshotOf(e, bs);
    const codes = checks(snap, now, { previous: previousOf(e), policy: settings.policy });
    const split = splits.get(e.id)!;
    return {
      row: e,
      snap,
      split,
      worked: worked.get(e.id) ?? 0,
      breakSecs: breakSeconds(snap, now),
      gross: grossOf(e),
      codes,
    };
  });
  return { settings, entries, people, pay };
}

/** A refusal from the lock trigger (an approved pay period), answered as 409 TIMESHEET_LOCKED. */
export function lockedFrom(error: unknown): AppError | null {
  for (
    let e = error as { message?: string; cause?: unknown } | undefined;
    e;
    e = e.cause as typeof e
  )
    if (e.message?.includes('TIMESHEET_LOCKED'))
      return conflict('That time is in an approved pay period', 'TIMESHEET_LOCKED');
  return null;
}

const snapshotOf = (e: EntryRow, bs: BreakRow[]): TimeSnapshot => ({
  clockedInAt: e.clockedInAt.toISOString(),
  clockedOutAt: iso(e.clockedOutAt),
  jobRoleId: e.jobRoleId,
  breaks: bs
    .filter((b) => b.entryId === e.id)
    .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime() || a.id.localeCompare(b.id))
    .map((b) => ({
      id: b.id,
      startedAt: b.startedAt.toISOString(),
      endedAt: iso(b.endedAt),
      paid: b.paid,
    })),
});

/** The snapshot's fields in a fixed order: jsonb keeps keys in its own order, so stored ones compare by value. */
const canonical = (x: TimeSnapshot) =>
  JSON.stringify([
    x.clockedInAt,
    x.clockedOutAt,
    x.jobRoleId,
    x.breaks.map((b) => [b.id, b.startedAt, b.endedAt, b.paid]),
  ]);
const sameSnapshot = (a: TimeSnapshot, b: TimeSnapshot) => canonical(a) === canonical(b);

/**
 * Timesheets (phase 6 slice 4): pay periods per business, each location's timesheets for one (hours, the federal weekly
 * overtime split, a gross estimate for `payroll:run`), edits of time entries with a reason that a manager applies
 * (`time:approve`; someone with only `staff:manage` asks and waits), per-person approval, and approving the period, which
 * locks its time (trigger). An applied edit replays the Relay clock events it set free (held in the sync quarantine).
 */
export const timesheetRoutes: FastifyPluginAsyncZod<{ db: Db; ledger: LedgerService }> = async (
  app,
  { db, ledger },
) => {
  const has = (c: AccessClaims, p: string) => c.perms.includes(p);
  const canSeePay = (c: AccessClaims) => has(c, 'payroll:run');
  const canApprove = (c: AccessClaims) => has(c, 'time:approve');
  /** Timesheets: managers who approve time, payroll, and staff managers (who see hours and ask for edits). */
  const seeTime = async (req: FastifyRequest) => {
    await app.requireUser(req);
    if (!canApprove(req.user) && !canSeePay(req.user) && !has(req.user, 'staff:manage'))
      throw forbidden('Missing permission time:approve', 'MISSING_PERMISSION');
  };
  /** Edits: those who approve time, or manage staff (their edits wait for a manager). */
  const editTime = async (req: FastifyRequest) => {
    await app.requireUser(req);
    if (!canApprove(req.user) && !has(req.user, 'staff:manage'))
      throw forbidden('Missing permission time:approve', 'MISSING_PERMISSION');
  };
  const approveTime = app.requirePermission('time:approve');
  const payroll = app.requirePermission('payroll:run');
  /** Owners may approve their own hours (recorded as self-approved); everyone else needs another approver. */
  const isOwner = (c: AccessClaims) => c.role === 'owner';
  const ownTimeRefused = () =>
    forbidden('Another approver must approve your own hours', 'OWN_TIME');

  /** The signed-in person's memberships in this organisation (one user may hold several). */
  async function mineOf(tx: Tx, c: AccessClaims) {
    const rows = await tx
      .select({ id: memberships.id })
      .from(memberships)
      .where(eq(memberships.userId, c.sub));
    return new Set(rows.map((r) => r.id));
  }

  async function placeOf(tx: Tx, c: AccessClaims, locationId: string): Promise<Place> {
    const [place] = await tx.select().from(locations).where(eq(locations.id, locationId));
    if (!place) throw notFound('Location not found');
    assertLocationAccess(c, place);
    return place;
  }

  const settingsOf = labourSettingsOf;
  const sheet = (tx: Tx, c: AccessClaims, place: Place, period: PeriodRow, only?: string) =>
    timeSheetOf(tx, place, period, canSeePay(c), only);

  async function periodsOf(tx: Tx, businessId: string) {
    return tx
      .select()
      .from(payPeriods)
      .where(eq(payPeriods.businessId, businessId))
      .orderBy(desc(payPeriods.startsOn));
  }

  /** The period asked for, else the one holding today, else the latest. */
  function pickPeriod(periods: PeriodRow[], today: string, periodId?: string) {
    if (periodId) {
      const p = periods.find((x) => x.id === periodId);
      if (!p) throw notFound('Pay period not found');
      return p;
    }
    return periods.find((p) => p.startsOn <= today && today <= p.endsOn) ?? periods[0] ?? null;
  }

  const todayAt = (p: Place) => tradingDay(new Date(), p.timezone, p.dayRolloverHour);

  async function rolesById(tx: Tx, businessId: string) {
    const rows = await tx
      .select({ id: jobRoles.id, name: jobRoles.name })
      .from(jobRoles)
      .where(eq(jobRoles.businessId, businessId));
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  async function namesOf(tx: Tx, ids: string[]) {
    if (ids.length === 0) return new Map<string, string>();
    const rows = await tx
      .select({ id: memberships.id, name: users.displayName })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(inArray(memberships.id, ids));
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  async function changeDtos(tx: Tx, rows: ChangeRow[], businessId: string): Promise<TimeChange[]> {
    if (rows.length === 0) return [];
    const entries = await tx
      .select()
      .from(timeEntries)
      .where(
        inArray(
          timeEntries.id,
          rows.map((r) => r.entryId),
        ),
      );
    const byId = new Map(entries.map((e) => [e.id, e]));
    const names = await namesOf(tx, [...new Set(entries.map((e) => e.membershipId))]);
    const roles = await rolesById(tx, businessId);
    return rows.map((r) => {
      const e = byId.get(r.entryId)!;
      return {
        id: r.id,
        entryId: r.entryId,
        membershipId: e.membershipId,
        personName: names.get(e.membershipId) ?? 'Someone',
        tradingDay: e.tradingDay,
        jobRoleName: e.jobRoleId ? (roles.get(e.jobRoleId) ?? null) : null,
        kind: r.kind as TimeChange['kind'],
        before: r.before as TimeSnapshot,
        after: r.after as TimeSnapshot,
        reason: r.reason,
        status: r.status as TimeChange['status'],
        requestedByName: r.requestedByName,
        decidedByName: r.decidedByName,
        decidedAt: iso(r.decidedAt),
        rejectReason: r.rejectReason,
        selfApproved: r.selfApproved,
        createdAt: r.createdAt.toISOString(),
      };
    });
  }

  /**
   * Everyone's time at a location for a period: each entry with its worked seconds (rounded as the location says), the
   * overtime split over the person's whole workweeks in the business, and the gross estimate at the rate of its job role
   * on its day.
   */
  /** Planned (published) seconds per person at the location in the period: the rota beside the time worked. */
  async function rotaSecondsOf(tx: Tx, place: Place, period: PeriodRow) {
    const out = new Map<string, number>();
    for (const r of await publishedShifts(tx, place.id, period.startsOn, period.endsOn))
      out.set(r.membershipId, (out.get(r.membershipId) ?? 0) + plannedSeconds(r));
    return out;
  }

  async function rowsOf(
    tx: Tx,
    place: Place,
    period: PeriodRow,
    s: Awaited<ReturnType<typeof sheet>>,
    /** The viewer's own memberships. */
    me: Set<string>,
  ): Promise<TimesheetRow[]> {
    const pending = s.entries.length
      ? await tx
          .select({ entryId: timeEntryChanges.entryId })
          .from(timeEntryChanges)
          .where(
            and(
              eq(timeEntryChanges.status, 'pending'),
              inArray(
                timeEntryChanges.entryId,
                s.entries.map((e) => e.row.id),
              ),
            ),
          )
      : [];
    const waiting = new Set(pending.map((p) => p.entryId));
    const approvals = await tx
      .select()
      .from(timesheetApprovals)
      .where(
        and(
          eq(timesheetApprovals.payPeriodId, period.id),
          eq(timesheetApprovals.locationId, place.id),
        ),
      );
    const names = await namesOf(tx, s.people);
    const rota = await rotaSecondsOf(tx, place, period);
    const tips = s.pay ? await tipsForPayroll(tx, place, period.startsOn, period.endsOn) : null;
    return s.people
      .map((mid): TimesheetRow => {
        const mine = s.entries.filter((e) => e.row.membershipId === mid);
        const sum = (f: (e: (typeof mine)[number]) => number) => mine.reduce((n, e) => n + f(e), 0);
        const approval = approvals.find((a) => a.membershipId === mid);
        const openEntries = mine.filter((e) => !e.row.clockedOutAt).length;
        const pendingEdits = mine.filter((e) => waiting.has(e.row.id)).length;
        const missedBreaks = mine.filter((e) => e.codes.includes('no_break')).length;
        const unpriced = mine.filter((e) => e.gross === null).length;
        const status: TimesheetRow['status'] = approval
          ? 'approved'
          : openEntries
            ? 'open_entry'
            : pendingEdits
              ? 'edit_waiting'
              : missedBreaks
                ? 'missed_break'
                : 'ready';
        return {
          membershipId: mid,
          name: names.get(mid) ?? 'Someone',
          shifts: mine.length,
          workedSeconds: sum((e) => e.worked),
          rotaSeconds: rota.get(mid) ?? 0,
          regularSeconds: sum((e) => e.split.regularSeconds),
          overtimeSeconds: sum((e) => e.split.overtimeSeconds + e.split.doubleTimeSeconds),
          breakSeconds: sum((e) => e.breakSecs),
          missedBreaks,
          grossMinor: s.pay && unpriced === 0 ? sum((e) => e.gross ?? 0) : null,
          tipsMinor: tips
            ? (tips.get(mid)?.cardMinor ?? 0) + (tips.get(mid)?.cashMinor ?? 0)
            : null,
          unpriced,
          openEntries,
          pendingEdits,
          approved: approval
            ? {
                byName: approval.approvedByName,
                at: approval.createdAt.toISOString(),
                workedSeconds: approval.workedSeconds,
                selfApproved: approval.selfApproved,
              }
            : null,
          status,
          isYou: me.has(mid),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  // ─── Pay periods ─────────────────────────────────────────────────────────────

  app.get(
    '/businesses/:businessId/pay-periods',
    {
      preHandler: seeTime,
      schema: {
        tags: ['staff'],
        summary: 'Pay periods of a business, newest first',
        security: bearer,
        params: z.object({ businessId: uuidSchema }),
        response: { 200: payPeriodListSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const c = req.user;
        if (c.bid && c.bid !== req.params.businessId)
          throw forbidden('That business is outside your access', 'OUT_OF_SCOPE');
        await assertBusinessExists(tx, req.params.businessId);
        return { periods: (await periodsOf(tx, req.params.businessId)).map(periodDto) };
      }),
  );

  app.post(
    '/businesses/:businessId/pay-periods',
    {
      preHandler: payroll,
      schema: {
        tags: ['staff'],
        summary: 'Add a pay period (payroll:run, business-wide); periods never overlap',
        security: bearer,
        params: z.object({ businessId: uuidSchema }),
        body: payPeriodInputSchema,
        response: { 201: payPeriodSchema, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        const c = req.user;
        assertBusinessWide(c, req.params.businessId);
        // One at a time per business, so two overlapping periods cannot both pass the check.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${`pay_periods:${req.params.businessId}`}))`,
        );
        const b = req.body;
        const [overlap] = await tx
          .select({ id: payPeriods.id })
          .from(payPeriods)
          .where(
            and(
              eq(payPeriods.businessId, req.params.businessId),
              lte(payPeriods.startsOn, b.endsOn),
              gte(payPeriods.endsOn, b.startsOn),
            ),
          );
        if (overlap) throw conflict('That overlaps a pay period already there', 'PERIOD_OVERLAPS');
        const [row] = await tx
          .insert(payPeriods)
          .values({
            orgId: c.org,
            businessId: req.params.businessId,
            startsOn: b.startsOn,
            endsOn: b.endsOn,
            payDate: b.payDate,
            createdByName: await nameOf(tx, c.sub),
          })
          .returning();
        return periodDto(row!);
      });
      return reply.code(201).send(out);
    },
  );

  app.post(
    '/pay-periods/:id/approve',
    {
      preHandler: payroll,
      schema: {
        tags: ['staff'],
        summary:
          'Approve a pay period (payroll:run): every timesheet approved, nothing open or waiting; locks its time',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        response: { 200: payPeriodSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const c = req.user;
        const [period] = await tx
          .select()
          .from(payPeriods)
          .where(eq(payPeriods.id, req.params.id))
          .for('update');
        if (!period) throw notFound('Pay period not found');
        assertBusinessWide(c, period.businessId);
        if (period.status !== 'open')
          throw conflict('This pay period is already approved', 'PERIOD_APPROVED');
        const inPeriod = and(
          eq(timeEntries.businessId, period.businessId),
          gte(timeEntries.tradingDay, period.startsOn),
          lte(timeEntries.tradingDay, period.endsOn),
        );
        const entries = await tx
          .select({
            id: timeEntries.id,
            locationId: timeEntries.locationId,
            membershipId: timeEntries.membershipId,
            out: timeEntries.clockedOutAt,
          })
          .from(timeEntries)
          .where(inPeriod);
        const open = entries.filter((e) => !e.out).length;
        const [{ waiting } = { waiting: 0 }] = entries.length
          ? await tx
              .select({ waiting: sql<number>`count(*)::int` })
              .from(timeEntryChanges)
              .where(
                and(
                  eq(timeEntryChanges.status, 'pending'),
                  inArray(
                    timeEntryChanges.entryId,
                    entries.map((e) => e.id),
                  ),
                ),
              )
          : [];
        const approvals = await tx
          .select()
          .from(timesheetApprovals)
          .where(eq(timesheetApprovals.payPeriodId, period.id));
        const sheets = new Set(entries.map((e) => `${e.locationId}:${e.membershipId}`));
        const unapproved = [...sheets].filter(
          (k) => !approvals.some((a) => `${a.locationId}:${a.membershipId}` === k),
        ).length;
        if (open || waiting || unapproved)
          throw new AppError(
            409,
            'NOT_READY',
            `Not ready: ${[
              open ? `${open} still clocked in` : null,
              waiting ? `${waiting} edit${waiting === 1 ? '' : 's'} waiting` : null,
              unapproved
                ? `${unapproved} timesheet${unapproved === 1 ? '' : 's'} not approved`
                : null,
            ]
              .filter(Boolean)
              .join(', ')}`,
            { open, waiting, unapproved },
          );
        const [row] = await tx
          .update(payPeriods)
          .set({
            status: 'approved',
            approvedAt: new Date(),
            approvedByName: await nameOf(tx, c.sub),
          })
          .where(eq(payPeriods.id, period.id))
          .returning();
        return periodDto(row!);
      }),
  );

  // ─── Timesheets ──────────────────────────────────────────────────────────────

  app.get(
    '/locations/:locationId/timesheets',
    {
      preHandler: seeTime,
      schema: {
        tags: ['staff'],
        summary: "A location's timesheets for a pay period (gross estimates for payroll:run only)",
        security: bearer,
        params: z.object({ locationId: uuidSchema }),
        querystring: timesheetsQuerySchema,
        response: { 200: timesheetsSchema, ...errors },
      },
    },
    async (req): Promise<Timesheets> =>
      withTenant(db, req.user.org, async (tx) => {
        const c = req.user;
        const place = await placeOf(tx, c, req.params.locationId);
        const periods = await periodsOf(tx, place.businessId);
        const period = pickPeriod(periods, todayAt(place), req.query.periodId);
        const settings = await settingsOf(tx, place.id);
        const warnings = [overtimeWarning(settings.state), payRuleWarning(settings.state)].filter(
          (w): w is string => !!w,
        );
        const base = {
          locationId: place.id,
          locationName: place.name,
          timezone: place.timezone,
          businessId: place.businessId,
          periods: periods.map(periodDto),
          warnings,
          overtimeRule: settings.rule,
          canSeePay: canSeePay(c),
          canApprove: canApprove(c),
          canApproveOwn: canApprove(c) && isOwner(c),
        };
        const pendingRows = await tx
          .select()
          .from(timeEntryChanges)
          .where(
            and(eq(timeEntryChanges.locationId, place.id), eq(timeEntryChanges.status, 'pending')),
          )
          .orderBy(asc(timeEntryChanges.createdAt));
        const pending = await changeDtos(tx, pendingRows, place.businessId);
        if (!period)
          return {
            ...base,
            period: null,
            rows: [],
            totals: {
              workedSeconds: 0,
              rotaSeconds: 0,
              overtimeSeconds: 0,
              grossMinor: null,
              needsLook: 0,
            },
            pending,
          };
        const s = await sheet(tx, c, place, period);
        const rows = await rowsOf(tx, place, period, s, await mineOf(tx, c));
        const gross = rows.every((r) => r.grossMinor !== null)
          ? rows.reduce((n, r) => n + (r.grossMinor ?? 0), 0)
          : null;
        return {
          ...base,
          period: periodDto(period),
          rows,
          totals: {
            workedSeconds: rows.reduce((n, r) => n + r.workedSeconds, 0),
            rotaSeconds: [...(await rotaSecondsOf(tx, place, period)).values()].reduce(
              (n, x) => n + x,
              0,
            ),
            overtimeSeconds: rows.reduce((n, r) => n + r.overtimeSeconds, 0),
            grossMinor: canSeePay(c) && rows.length ? gross : null,
            needsLook: rows.filter((r) => r.status !== 'ready' && r.status !== 'approved').length,
          },
          pending: pending.filter(
            (p) => p.tradingDay >= period.startsOn && p.tradingDay <= period.endsOn,
          ),
        };
      }),
  );

  app.get(
    '/locations/:locationId/timesheets/:membershipId',
    {
      preHandler: seeTime,
      schema: {
        tags: ['staff'],
        summary: "One person's timesheet at a location: entries, breaks, overtime, edits",
        security: bearer,
        params: z.object({ locationId: uuidSchema, membershipId: uuidSchema }),
        querystring: timesheetsQuerySchema,
        response: { 200: personTimesheetSchema, ...errors },
      },
    },
    async (req): Promise<PersonTimesheet> =>
      withTenant(db, req.user.org, async (tx) => {
        const c = req.user;
        const place = await placeOf(tx, c, req.params.locationId);
        const mid = req.params.membershipId;
        const periods = await periodsOf(tx, place.businessId);
        const period = pickPeriod(periods, todayAt(place), req.query.periodId);
        const names = await namesOf(tx, [mid]);
        if (!names.has(mid)) throw notFound('Person not found');
        const roles = await rolesById(tx, place.businessId);
        const rateRows = await tx
          .select()
          .from(staffRates)
          .where(
            and(eq(staffRates.businessId, place.businessId), eq(staffRates.membershipId, mid)),
          );
        const jobRoleIds = [...new Set(rateRows.map((r) => r.jobRoleId))];
        const mine = await mineOf(tx, c);
        const base = {
          locationId: place.id,
          timezone: place.timezone,
          periods: periods.map(periodDto),
          membershipId: mid,
          name: names.get(mid)!,
          jobRoles: jobRoleIds
            .filter((id) => roles.has(id))
            .map((id) => ({ id, name: roles.get(id)! }))
            .sort((a, b) => a.name.localeCompare(b.name)),
          canSeePay: canSeePay(c),
          canApprove: canApprove(c),
          canApproveOwn: canApprove(c) && isOwner(c),
          isYou: mine.has(mid),
        };
        if (!period) return { ...base, period: null, row: null, entries: [] };
        const s = await sheet(tx, c, place, period, mid);
        const [row] = await rowsOf(tx, place, period, s, mine);
        const changeRows = s.entries.length
          ? await tx
              .select()
              .from(timeEntryChanges)
              .where(
                inArray(
                  timeEntryChanges.entryId,
                  s.entries.map((e) => e.row.id),
                ),
              )
              .orderBy(asc(timeEntryChanges.createdAt))
          : [];
        const changes = await changeDtos(tx, changeRows, place.businessId);
        const locked = period.status !== 'open';
        const entries: TimesheetEntry[] = s.entries.map((e) => ({
          entryId: e.row.id,
          jobRoleId: e.row.jobRoleId,
          jobRoleName: e.row.jobRoleId ? (roles.get(e.row.jobRoleId) ?? null) : null,
          clockedInAt: e.snap.clockedInAt,
          clockedOutAt: e.snap.clockedOutAt,
          onBreakSince: e.snap.breaks.find((b) => !b.endedAt)?.startedAt ?? null,
          workedSeconds: e.worked,
          breakSeconds: e.breakSecs,
          tradingDay: e.row.tradingDay,
          source: e.row.source,
          regularSeconds: e.split.regularSeconds,
          overtimeSeconds: e.split.overtimeSeconds + e.split.doubleTimeSeconds,
          grossMinor: s.pay ? e.gross : null,
          checks: e.codes.map((k) => CHECK_LABEL[k]),
          breaks: e.snap.breaks,
          changes: changes.filter((x) => x.entryId === e.row.id),
          locked,
        }));
        return { ...base, period: periodDto(period), row: row ?? null, entries };
      }),
  );

  app.post(
    '/locations/:locationId/timesheets/approve',
    {
      preHandler: approveTime,
      schema: {
        tags: ['staff'],
        summary:
          "Approve people's timesheets for a pay period (time:approve): none clocked in or with edits waiting",
        security: bearer,
        params: z.object({ locationId: uuidSchema }),
        body: approveTimesheetsSchema,
        response: { 200: z.object({ approved: z.number().int() }), ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const c = req.user;
        const place = await placeOf(tx, c, req.params.locationId);
        const [period] = await tx
          .select()
          .from(payPeriods)
          .where(
            and(eq(payPeriods.id, req.body.periodId), eq(payPeriods.businessId, place.businessId)),
          );
        if (!period) throw notFound('Pay period not found');
        if (period.status !== 'open')
          throw conflict('This pay period is already approved', 'TIMESHEET_LOCKED');
        const s = await sheet(tx, c, place, period);
        const rows = await rowsOf(tx, place, period, s, await mineOf(tx, c));
        const byName = await nameOf(tx, c.sub);
        let approved = 0;
        for (const mid of req.body.membershipIds) {
          const row = rows.find((r) => r.membershipId === mid);
          if (!row) throw conflict('That person has no time here in this period', 'NO_TIME');
          if (row.status === 'approved') continue;
          if (row.isYou && !isOwner(c)) throw ownTimeRefused();
          if (row.status === 'open_entry' || row.status === 'edit_waiting')
            throw conflict(
              `${row.name}: ${row.status === 'open_entry' ? 'still clocked in' : 'an edit is waiting'}`,
              'NOT_READY',
            );
          await tx.insert(timesheetApprovals).values({
            orgId: c.org,
            payPeriodId: period.id,
            locationId: place.id,
            membershipId: mid,
            workedSeconds: row.workedSeconds,
            overtimeSeconds: row.overtimeSeconds,
            approvedByMembershipId: c.mid,
            approvedByName: byName,
            selfApproved: row.isYou,
          });
          approved += 1;
        }
        return { approved };
      }),
  );

  // ─── Edits ───────────────────────────────────────────────────────────────────

  /** What the entry becomes, checked: inside its own times, breaks inside it, no overlap with the person's other time. */
  async function afterOf(
    tx: Tx,
    entry: EntryRow,
    before: TimeSnapshot,
    b: TimeChangeInput,
  ): Promise<TimeSnapshot> {
    if (b.kind === 'close') {
      if (before.clockedOutAt) throw conflict('This entry is already clocked out', 'NOT_OPEN');
      return {
        ...before,
        clockedOutAt: b.clockedOutAt,
        breaks: before.breaks.map((x) => ({ ...x, endedAt: x.endedAt ?? b.clockedOutAt })),
      };
    }
    const given =
      b.breaks ?? before.breaks.map((x) => ({ ...x, endedAt: x.endedAt ?? b.clockedOutAt }));
    const ids = new Set(given.filter((x) => x.id).map((x) => x.id));
    if (before.breaks.some((x) => !ids.has(x.id)))
      throw conflict(
        'Every break of the entry must stay (set it to no time instead)',
        'BREAK_MISSING',
      );
    if (given.some((x) => x.id && !before.breaks.some((y) => y.id === x.id)))
      throw conflict('That break is not part of this entry', 'BREAK_MISSING');
    let jobRoleId = b.jobRoleId === undefined ? before.jobRoleId : b.jobRoleId;
    if (jobRoleId && jobRoleId !== before.jobRoleId) {
      const [role] = await tx
        .select({ id: jobRoles.id })
        .from(jobRoles)
        .where(and(eq(jobRoles.id, jobRoleId), eq(jobRoles.businessId, entry.businessId)));
      if (!role) throw notFound('Job role not found');
    }
    jobRoleId ??= null;
    return {
      clockedInAt: b.clockedInAt ?? before.clockedInAt,
      clockedOutAt: b.clockedOutAt,
      jobRoleId,
      breaks: given
        .map((x) => ({
          id: x.id ?? newId(),
          startedAt: x.startedAt,
          endedAt: x.endedAt,
          paid: x.paid,
        }))
        .sort((x, y) => x.startedAt.localeCompare(y.startedAt) || x.id.localeCompare(y.id)),
    };
  }

  async function checkAfter(tx: Tx, entry: EntryRow, after: TimeSnapshot) {
    const t = (s: string) => Date.parse(s);
    const inAt = t(after.clockedInAt);
    const outAt = t(after.clockedOutAt!);
    if (outAt < inAt) throw conflict('The clock-out is before the clock-in', 'BAD_TIMES');
    if (outAt > Date.now() + 60_000) throw conflict('The clock-out is in the future', 'BAD_TIMES');
    if (outAt - inAt > 24 * 3_600_000) throw conflict('A shift is at most 24 hours', 'BAD_TIMES');
    for (const x of after.breaks) {
      const a = t(x.startedAt);
      const z = t(x.endedAt!);
      if (z < a || a < inAt || z > outAt)
        throw conflict('Each break must be inside the shift and end after it starts', 'BAD_TIMES');
    }
    const [other] = await tx
      .select({ id: timeEntries.id })
      .from(timeEntries)
      .where(
        and(
          eq(timeEntries.membershipId, entry.membershipId),
          ne(timeEntries.id, entry.id),
          sql`${timeEntries.clockedInAt} < ${new Date(outAt)}`,
          sql`coalesce(${timeEntries.clockedOutAt}, now()) > ${new Date(inAt)}`,
        ),
      );
    if (other) throw conflict('That overlaps another shift of the same person', 'OVERLAPS');
  }

  /** Write an applied edit to the entry and its breaks (the guard lets them through for this change only). */
  async function applyChange(tx: Tx, change: ChangeRow, entry: EntryRow, place: Place) {
    const after = change.after as TimeSnapshot;
    await tx.execute(sql`select set_config('app.time_change', ${change.id}, true)`);
    const day = tradingDay(new Date(after.clockedInAt), place.timezone, place.dayRolloverHour);
    await tx
      .update(timeEntries)
      .set({
        clockedInAt: new Date(after.clockedInAt),
        clockedOutAt: after.clockedOutAt ? new Date(after.clockedOutAt) : null,
        jobRoleId: after.jobRoleId,
        tradingDay: day,
      })
      .where(eq(timeEntries.id, entry.id));
    const known = await tx.select().from(timeBreaks).where(eq(timeBreaks.entryId, entry.id));
    for (const x of after.breaks) {
      const have = known.find((k) => k.id === x.id);
      const values = {
        startedAt: new Date(x.startedAt),
        endedAt: x.endedAt ? new Date(x.endedAt) : null,
        paid: x.paid,
      };
      if (!have)
        await tx
          .insert(timeBreaks)
          .values({ id: x.id, orgId: entry.orgId, entryId: entry.id, ...values });
      else if (
        have.startedAt.getTime() !== values.startedAt.getTime() ||
        (have.endedAt?.getTime() ?? null) !== (values.endedAt?.getTime() ?? null) ||
        have.paid !== values.paid
      )
        await tx.update(timeBreaks).set(values).where(eq(timeBreaks.id, x.id));
    }
    await tx.execute(sql`select set_config('app.time_change', '', true)`);
    // The time an approval covered changed: it is approved again (the edit stays on record).
    await tx
      .delete(timesheetApprovals)
      .where(
        and(
          eq(timesheetApprovals.locationId, entry.locationId),
          eq(timesheetApprovals.membershipId, entry.membershipId),
          sql`${timesheetApprovals.payPeriodId} in (select id from pay_periods where business_id = ${entry.businessId} and status = 'open' and (${entry.tradingDay}::date between starts_on and ends_on or ${day}::date between starts_on and ends_on))`,
        ),
      );
  }

  /**
   * Relay clock events of this person held in the sync quarantine (someone still clocked in here was clocked in on a
   * Relay too, ALREADY_CLOCKED_IN): with the entry fixed, replay them, each once, in order.
   */
  async function releaseHeld(tx: Tx, membershipId: string, byName: string) {
    const held = await tx
      .selectDistinct({
        locationId: syncQuarantine.locationId,
        aggregateId: syncQuarantine.aggregateId,
      })
      .from(syncQuarantine)
      .where(
        and(
          eq(syncQuarantine.status, 'open'),
          sql`${syncQuarantine.type} like 'time.%'`,
          sql`${syncQuarantine.payload} -> 'entry' ->> 'membershipId' = ${membershipId}`,
        ),
      );
    let replayed = 0;
    let stillHeld = 0;
    for (const aggregate of held) {
      const r = await replay(tx, (relay) => applyContextFor(tx, relay, ledger), aggregate, byName);
      replayed += r.replayed;
      stillHeld += r.stillHeld;
    }
    return { replayed, stillHeld };
  }

  async function entryFor(tx: Tx, c: AccessClaims, id: string) {
    const [entry] = await tx.select().from(timeEntries).where(eq(timeEntries.id, id)).for('update');
    if (!entry) throw notFound('Time entry not found');
    const place = await placeOf(tx, c, entry.locationId);
    const bs = await tx.select().from(timeBreaks).where(eq(timeBreaks.entryId, entry.id));
    return { entry, place, before: snapshotOf(entry, bs) };
  }

  async function lockedDay(tx: Tx, businessId: string, ...days: string[]) {
    const [p] = await tx
      .select({ id: payPeriods.id })
      .from(payPeriods)
      .where(
        and(
          eq(payPeriods.businessId, businessId),
          ne(payPeriods.status, 'open'),
          sql`(${sql.join(
            days.map(
              (d) => sql`${d}::date between ${payPeriods.startsOn} and ${payPeriods.endsOn}`,
            ),
            sql` or `,
          )})`,
        ),
      );
    if (p) throw conflict('That time is in an approved pay period', 'TIMESHEET_LOCKED');
  }

  app.post(
    '/time-entries/:id/changes',
    {
      preHandler: editTime,
      schema: {
        tags: ['staff'],
        summary:
          "Close a forgotten clock-in or correct a time entry, with a reason; applied at once with time:approve (not for one's own hours, except an owner's, recorded), else waits for a manager",
        security: bearer,
        params: z.object({ id: uuidSchema }),
        body: timeChangeInputSchema,
        response: { 201: timeChangeResultSchema, ...errors },
      },
    },
    async (req, reply) => {
      try {
        const out = await withTenant(db, req.user.org, async (tx) => {
          const c = req.user;
          const { entry, place, before } = await entryFor(tx, c, req.params.id);
          const after = await afterOf(tx, entry, before, req.body);
          await checkAfter(tx, entry, after);
          const day = tradingDay(
            new Date(after.clockedInAt),
            place.timezone,
            place.dayRolloverHour,
          );
          await lockedDay(tx, entry.businessId, entry.tradingDay, day);
          const [waiting] = await tx
            .select({ id: timeEntryChanges.id })
            .from(timeEntryChanges)
            .where(
              and(eq(timeEntryChanges.entryId, entry.id), eq(timeEntryChanges.status, 'pending')),
            );
          if (waiting) throw conflict('An edit of this entry is already waiting', 'EDIT_WAITING');
          const byName = await nameOf(tx, c.sub);
          // Someone's own hours wait for another approver; an owner's apply at once and say so.
          const own = (await mineOf(tx, c)).has(entry.membershipId);
          const apply = canApprove(c) && (!own || isOwner(c));
          const [change] = await tx
            .insert(timeEntryChanges)
            .values({
              orgId: c.org,
              businessId: entry.businessId,
              locationId: entry.locationId,
              entryId: entry.id,
              kind: req.body.kind,
              before,
              after,
              reason: req.body.reason,
              status: apply ? 'applied' : 'pending',
              requestedByMembershipId: c.mid,
              requestedByName: byName,
              decidedByName: apply ? byName : null,
              decidedByMembershipId: apply ? c.mid : null,
              decidedAt: apply ? new Date() : null,
              selfApproved: apply && own,
            })
            .returning();
          let released = { replayed: 0, stillHeld: 0 };
          if (apply) {
            await applyChange(tx, change!, entry, place);
            released = await releaseHeld(tx, entry.membershipId, byName);
          }
          const [dto] = await changeDtos(tx, [change!], entry.businessId);
          return { change: dto!, released };
        });
        return reply.code(201).send(out);
      } catch (e) {
        throw lockedFrom(e) ?? e;
      }
    },
  );

  app.post(
    '/time-entry-changes/:id/approve',
    {
      preHandler: approveTime,
      schema: {
        tags: ['staff'],
        summary:
          'Approve an edit waiting (time:approve, never of your own hours unless an owner): applied as asked for',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        response: { 200: timeChangeResultSchema, ...errors },
      },
    },
    async (req) => {
      try {
        return await withTenant(db, req.user.org, async (tx) => {
          const c = req.user;
          const [change] = await tx
            .select()
            .from(timeEntryChanges)
            .where(eq(timeEntryChanges.id, req.params.id))
            .for('update');
          if (!change) throw notFound('Edit not found');
          if (change.status !== 'pending')
            throw conflict('This edit is already decided', 'DECIDED');
          const { entry, place, before } = await entryFor(tx, c, change.entryId);
          // The entry moved on since the edit was asked for (the clock, or another edit): ask again.
          if (!sameSnapshot(before, change.before as TimeSnapshot))
            throw conflict('The entry changed since this edit was asked for', 'STALE_EDIT');
          const own = (await mineOf(tx, c)).has(entry.membershipId);
          if (own && !isOwner(c)) throw ownTimeRefused();
          await checkAfter(tx, entry, change.after as TimeSnapshot);
          const byName = await nameOf(tx, c.sub);
          const [decided] = await tx
            .update(timeEntryChanges)
            .set({
              status: 'applied',
              decidedByName: byName,
              decidedByMembershipId: c.mid,
              decidedAt: new Date(),
              selfApproved: own,
            })
            .where(eq(timeEntryChanges.id, change.id))
            .returning();
          await applyChange(tx, decided!, entry, place);
          const released = await releaseHeld(tx, entry.membershipId, byName);
          const [dto] = await changeDtos(tx, [decided!], entry.businessId);
          return { change: dto!, released };
        });
      } catch (e) {
        throw lockedFrom(e) ?? e;
      }
    },
  );

  app.post(
    '/time-entry-changes/:id/reject',
    {
      preHandler: approveTime,
      schema: {
        tags: ['staff'],
        summary: 'Reject an edit waiting (time:approve), with a reason; the entry stays as it was',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        body: rejectTimeChangeSchema,
        response: { 200: timeChangeSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const c = req.user;
        const [change] = await tx
          .select()
          .from(timeEntryChanges)
          .where(eq(timeEntryChanges.id, req.params.id))
          .for('update');
        if (!change) throw notFound('Edit not found');
        await placeOf(tx, c, change.locationId);
        if (change.status !== 'pending') throw conflict('This edit is already decided', 'DECIDED');
        const [decided] = await tx
          .update(timeEntryChanges)
          .set({
            status: 'rejected',
            decidedByName: await nameOf(tx, c.sub),
            decidedByMembershipId: c.mid,
            decidedAt: new Date(),
            rejectReason: req.body.reason,
          })
          .where(eq(timeEntryChanges.id, change.id))
          .returning();
        const [dto] = await changeDtos(tx, [decided!], change.businessId);
        return dto!;
      }),
  );
};
