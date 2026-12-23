import { schema } from '@tably/db/pg';
import {
  errorResponseSchema,
  leaveAdjustmentInputSchema,
  leaveDecisionSchema,
  leavePageSchema,
  leavePolicyInputSchema,
  leavePolicySchema,
  leavePreviewQuerySchema,
  leavePreviewSchema,
  leaveRejectSchema,
  leaveRequestInputSchema,
  leaveRequestSchema,
  tradingDay,
  uuidSchema,
  type LeaveKind,
  type LeavePage,
  type LeavePolicy,
  type LeaveRequest,
  type LeaveStatus,
} from '@tably/domain';
import { leaveBalance, plannedSeconds, workedSeconds, type LeaveEvent } from '@tably/labour';
import { and, asc, eq, gte, inArray, isNotNull, lte, ne, or, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  assertBusinessExists,
  assertBusinessWide,
  assertLocationAccess,
  conflict,
  isUniqueViolation,
} from '../authz';
import type { AccessClaims } from '../auth/claims';
import { withTenant, type Db, type Tx } from '../db';
import { AppError, forbidden, notFound } from '../errors';
import { nameOf } from '../finance/bank';
import { lockedFrom } from './timesheets';

const {
  leaveAdjustments,
  leavePolicies,
  leaveRequests,
  locations,
  memberships,
  rotaShifts,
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

type Place = typeof locations.$inferSelect;
type PolicyRow = typeof leavePolicies.$inferSelect;
type RequestRow = typeof leaveRequests.$inferSelect;

const policyDto = (p: PolicyRow): LeavePolicy => ({
  id: p.id,
  businessId: p.businessId,
  name: p.name,
  kind: p.kind as LeaveKind,
  trackedBy: p.trackedBy as LeavePolicy['trackedBy'],
  accrualPpm: p.accrualPpm,
  yearlyGrantSeconds: p.yearlyGrantSeconds,
  capSeconds: p.capSeconds,
  carryOverSeconds: p.carryOverSeconds,
  isActive: p.isActive,
});

/**
 * Leave (phase 6 slice 6): policies (`payroll:run`, business-wide), balances, requests and their approval
 * (`time:approve` at the request's location; never one's own, except an owner's, recorded). Anyone may ask for their
 * own leave; staff managers and approvers may ask for someone else. Approving takes the person off their rota shifts
 * on those days: shifts with a job role become open shifts, others leave the rota.
 */
export const leaveRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const has = (c: AccessClaims, p: string) => c.perms.includes(p);
  const canApprove = (c: AccessClaims) => has(c, 'time:approve');
  const forOthers = (c: AccessClaims) => has(c, 'staff:manage') || canApprove(c);
  const isOwner = (c: AccessClaims) => c.role === 'owner';
  const signedIn = async (req: FastifyRequest) => app.requireUser(req);
  const payroll = app.requirePermission('payroll:run');
  const approve = app.requirePermission('time:approve');

  async function placeOf(tx: Tx, c: AccessClaims, locationId: string): Promise<Place> {
    const [place] = await tx.select().from(locations).where(eq(locations.id, locationId));
    if (!place) throw notFound('Location not found');
    assertLocationAccess(c, place);
    return place;
  }

  async function mineOf(tx: Tx, c: AccessClaims) {
    const rows = await tx
      .select({ id: memberships.id })
      .from(memberships)
      .where(eq(memberships.userId, c.sub));
    return new Set(rows.map((r) => r.id));
  }

  const todayAt = (p: Place) => tradingDay(new Date(), p.timezone, p.dayRolloverHour);

  async function policiesOf(tx: Tx, businessId: string) {
    return tx
      .select()
      .from(leavePolicies)
      .where(eq(leavePolicies.businessId, businessId))
      .orderBy(asc(leavePolicies.name));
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

  /** Worked seconds per person and trading day, across the business (clocked-out entries). */
  async function workedOf(tx: Tx, businessId: string, people: string[]) {
    if (!people.length) return new Map<string, LeaveEvent[]>();
    const entries = await tx
      .select()
      .from(timeEntries)
      .where(
        and(
          eq(timeEntries.businessId, businessId),
          inArray(timeEntries.membershipId, people),
          isNotNull(timeEntries.clockedOutAt),
        ),
      );
    const bs = entries.length
      ? await tx
          .select()
          .from(timeBreaks)
          .where(
            inArray(
              timeBreaks.entryId,
              entries.map((e) => e.id),
            ),
          )
      : [];
    const now = new Date().toISOString();
    const out = new Map<string, LeaveEvent[]>();
    for (const e of entries) {
      const seconds = workedSeconds(
        {
          clockedInAt: e.clockedInAt.toISOString(),
          clockedOutAt: e.clockedOutAt!.toISOString(),
          breaks: bs
            .filter((b) => b.entryId === e.id)
            .map((b) => ({
              startedAt: b.startedAt.toISOString(),
              endedAt: b.endedAt?.toISOString() ?? null,
              paid: b.paid,
            })),
        },
        now,
        { autoBreakMinutes: null, autoBreakAfterMinutes: null },
      );
      const list = out.get(e.membershipId) ?? [];
      list.push({ day: e.tradingDay, kind: 'worked', seconds });
      out.set(e.membershipId, list);
    }
    return out;
  }

  /**
   * Balances of people under every policy on `asOf`. Tably-kept: the policy's rules over time worked, approved leave and
   * adjustments (with `extraTaken`, e.g. a pending request, as if approved). Provider-kept: the latest reported balance.
   */
  async function balancesOf(
    tx: Tx,
    businessId: string,
    people: string[],
    policies: PolicyRow[],
    asOf: string,
  ) {
    const worked = await workedOf(tx, businessId, people);
    const approved = people.length
      ? await tx
          .select()
          .from(leaveRequests)
          .where(
            and(
              eq(leaveRequests.businessId, businessId),
              inArray(leaveRequests.membershipId, people),
              eq(leaveRequests.status, 'approved'),
            ),
          )
      : [];
    const adjustments = people.length
      ? await tx
          .select()
          .from(leaveAdjustments)
          .where(
            and(
              eq(leaveAdjustments.businessId, businessId),
              inArray(leaveAdjustments.membershipId, people),
            ),
          )
          .orderBy(asc(leaveAdjustments.day), asc(leaveAdjustments.createdAt))
      : [];
    const year = asOf.slice(0, 4);
    return (membershipId: string, policy: PolicyRow, extraTaken: LeaveEvent[] = []) => {
      const mine = approved.filter(
        (r) => r.membershipId === membershipId && r.policyId === policy.id,
      );
      const takenSeconds = mine
        .filter((r) => r.startsOn.slice(0, 4) === year)
        .reduce((n, r) => n + r.seconds, 0);
      if (policy.trackedBy === 'none')
        return { policyId: policy.id, availableSeconds: null, reportedOn: null, takenSeconds };
      const adj = adjustments.filter(
        (a) => a.membershipId === membershipId && a.policyId === policy.id,
      );
      if (policy.trackedBy === 'provider') {
        const last = adj.filter((a) => a.kind === 'reported' && a.day <= asOf).at(-1);
        return {
          policyId: policy.id,
          availableSeconds: last?.seconds ?? null,
          reportedOn: last?.day ?? null,
          takenSeconds,
        };
      }
      const b = leaveBalance(
        {
          accrualPpm: policy.accrualPpm,
          yearlyGrantSeconds: policy.yearlyGrantSeconds,
          capSeconds: policy.capSeconds,
          carryOverSeconds: policy.carryOverSeconds,
        },
        [
          ...(worked.get(membershipId) ?? []),
          ...mine.map((r) => ({ day: r.startsOn, kind: 'taken' as const, seconds: r.seconds })),
          ...adj
            .filter((a) => a.kind === 'adjust')
            .map((a) => ({ day: a.day, kind: 'adjusted' as const, seconds: a.seconds })),
          ...extraTaken,
        ],
        asOf,
      );
      return {
        policyId: policy.id,
        availableSeconds: b.availableSeconds,
        reportedOn: null,
        takenSeconds,
      };
    };
  }

  /** The person's rota shifts on the request's days, at any location of the business. */
  async function shiftsOn(
    tx: Tx,
    businessId: string,
    membershipId: string,
    from: string,
    to: string,
  ) {
    return tx
      .select({ s: rotaShifts, locationName: locations.name })
      .from(rotaShifts)
      .innerJoin(locations, eq(locations.id, rotaShifts.locationId))
      .where(
        and(
          eq(rotaShifts.businessId, businessId),
          eq(rotaShifts.membershipId, membershipId),
          gte(rotaShifts.tradingDay, from),
          lte(rotaShifts.tradingDay, to),
        ),
      )
      .orderBy(asc(rotaShifts.startsAt));
  }

  async function dtos(tx: Tx, c: AccessClaims, rows: RequestRow[], asOf: string) {
    if (!rows.length) return [];
    const businessId = rows[0]!.businessId;
    const policies = await policiesOf(tx, businessId);
    const people = [...new Set(rows.map((r) => r.membershipId))];
    const names = await namesOf(tx, people);
    const balance = await balancesOf(tx, businessId, people, policies, asOf);
    const mine = await mineOf(tx, c);
    const out: LeaveRequest[] = [];
    for (const r of rows) {
      const policy = policies.find((p) => p.id === r.policyId)!;
      const clashes =
        r.status === 'pending'
          ? (await shiftsOn(tx, businessId, r.membershipId, r.startsOn, r.endsOn)).length
          : 0;
      const after =
        policy.trackedBy === 'tably'
          ? balance(
              r.membershipId,
              policy,
              r.status === 'pending'
                ? [{ day: r.startsOn, kind: 'taken', seconds: r.seconds }]
                : [],
            ).availableSeconds
          : null;
      out.push({
        id: r.id,
        locationId: r.locationId,
        membershipId: r.membershipId,
        personName: names.get(r.membershipId) ?? 'Someone',
        policyId: r.policyId,
        policyName: policy.name,
        kind: policy.kind as LeaveKind,
        trackedBy: policy.trackedBy as LeaveRequest['trackedBy'],
        startsOn: r.startsOn,
        endsOn: r.endsOn,
        seconds: r.seconds,
        note: r.note,
        status: r.status as LeaveStatus,
        requestedByName: r.requestedByName,
        decidedByName: r.decidedByName,
        decidedAt: r.decidedAt?.toISOString() ?? null,
        rejectReason: r.rejectReason,
        selfApproved: r.selfApproved,
        openedShifts: r.openedShifts,
        cancelledByName: r.cancelledByName,
        createdAt: r.createdAt.toISOString(),
        clashes,
        balanceAfterSeconds: after,
        isYou: mine.has(r.membershipId),
      });
    }
    return out;
  }

  /** People on a location's leave page: a job role in the business, a membership here, or a request here. */
  async function peopleAt(tx: Tx, p: Place) {
    const rows = await tx
      .selectDistinct({ id: memberships.id, name: users.displayName })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(
        and(
          eq(memberships.isActive, true),
          or(
            eq(memberships.locationId, p.id),
            sql`exists (select 1 from staff_rates r where r.membership_id = ${memberships.id} and r.business_id = ${p.businessId})`,
            sql`exists (select 1 from leave_requests l where l.membership_id = ${memberships.id} and l.location_id = ${p.id})`,
          ),
        ),
      );
    return rows.sort((a, b) => a.name.localeCompare(b.name));
  }

  async function requestFor(tx: Tx, c: AccessClaims, id: string) {
    const [row] = await tx
      .select()
      .from(leaveRequests)
      .where(eq(leaveRequests.id, id))
      .for('update');
    if (!row) throw notFound('Leave request not found');
    const place = await placeOf(tx, c, row.locationId);
    return { row, place };
  }

  // ─── Policies ────────────────────────────────────────────────────────────────

  app.get(
    '/businesses/:businessId/leave-policies',
    {
      preHandler: signedIn,
      schema: {
        tags: ['staff'],
        summary: "A business's leave policies",
        security: bearer,
        params: z.object({ businessId: uuidSchema }),
        response: { 200: z.object({ policies: z.array(leavePolicySchema) }), ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        if (req.user.bid && req.user.bid !== req.params.businessId)
          throw forbidden('That business is outside your access', 'OUT_OF_SCOPE');
        await assertBusinessExists(tx, req.params.businessId);
        return { policies: (await policiesOf(tx, req.params.businessId)).map(policyDto) };
      }),
  );

  app.post(
    '/businesses/:businessId/leave-policies',
    {
      preHandler: payroll,
      schema: {
        tags: ['staff'],
        summary: 'Add a leave policy (payroll:run, business-wide)',
        security: bearer,
        params: z.object({ businessId: uuidSchema }),
        body: leavePolicyInputSchema,
        response: { 201: leavePolicySchema, ...errors },
      },
    },
    async (req, reply) => {
      try {
        const out = await withTenant(db, req.user.org, async (tx) => {
          assertBusinessWide(req.user, req.params.businessId);
          const [row] = await tx
            .insert(leavePolicies)
            .values({
              ...req.body,
              orgId: req.user.org,
              businessId: req.params.businessId,
              updatedByName: await nameOf(tx, req.user.sub),
            })
            .returning();
          return policyDto(row!);
        });
        return reply.code(201).send(out);
      } catch (e) {
        if (isUniqueViolation(e)) throw conflict('A policy with that name exists', 'NAME_TAKEN');
        throw e;
      }
    },
  );

  app.put(
    '/leave-policies/:id',
    {
      preHandler: payroll,
      schema: {
        tags: ['staff'],
        summary: 'Change a leave policy (payroll:run); its kind and who keeps it stay',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        body: leavePolicyInputSchema,
        response: { 200: leavePolicySchema, ...errors },
      },
    },
    async (req) => {
      try {
        return await withTenant(db, req.user.org, async (tx) => {
          const [have] = await tx
            .select()
            .from(leavePolicies)
            .where(eq(leavePolicies.id, req.params.id));
          if (!have) throw notFound('Leave policy not found');
          assertBusinessWide(req.user, have.businessId);
          if (have.kind !== req.body.kind || have.trackedBy !== req.body.trackedBy)
            throw conflict(
              'A policy keeps its kind and who keeps its balance',
              'POLICY_KIND_FIXED',
            );
          const [row] = await tx
            .update(leavePolicies)
            .set({
              ...req.body,
              updatedByName: await nameOf(tx, req.user.sub),
              updatedAt: new Date(),
            })
            .where(eq(leavePolicies.id, have.id))
            .returning();
          return policyDto(row!);
        });
      } catch (e) {
        if (isUniqueViolation(e)) throw conflict('A policy with that name exists', 'NAME_TAKEN');
        throw e;
      }
    },
  );

  app.post(
    '/businesses/:businessId/leave-adjustments',
    {
      preHandler: payroll,
      schema: {
        tags: ['staff'],
        summary:
          'Add to or take from a Tably-kept leave balance, or record the balance the payroll provider reported (payroll:run)',
        security: bearer,
        params: z.object({ businessId: uuidSchema }),
        body: leaveAdjustmentInputSchema,
        response: { 201: z.object({ id: uuidSchema }), ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        assertBusinessWide(req.user, req.params.businessId);
        const b = req.body;
        const [policy] = await tx
          .select()
          .from(leavePolicies)
          .where(
            and(
              eq(leavePolicies.id, b.policyId),
              eq(leavePolicies.businessId, req.params.businessId),
            ),
          );
        if (!policy) throw notFound('Leave policy not found');
        const fits =
          (b.kind === 'adjust' && policy.trackedBy === 'tably') ||
          (b.kind === 'reported' && policy.trackedBy === 'provider');
        if (!fits)
          throw conflict(
            policy.trackedBy === 'provider'
              ? 'The payroll provider keeps this balance: record what it reported'
              : policy.trackedBy === 'none'
                ? 'Unpaid leave has no balance'
                : 'Tably keeps this balance: adjust it',
            'WRONG_BALANCE_KIND',
          );
        const [row] = await tx
          .insert(leaveAdjustments)
          .values({
            ...b,
            orgId: req.user.org,
            businessId: req.params.businessId,
            createdByName: await nameOf(tx, req.user.sub),
          })
          .returning({ id: leaveAdjustments.id });
        return row!;
      });
      return reply.code(201).send(out);
    },
  );

  // ─── Requests ────────────────────────────────────────────────────────────────

  app.get(
    '/locations/:locationId/leave',
    {
      preHandler: signedIn,
      schema: {
        tags: ['staff'],
        summary:
          "A location's leave: requests waiting, approved leave to come and balances (everyone sees their own)",
        security: bearer,
        params: z.object({ locationId: uuidSchema }),
        response: { 200: leavePageSchema, ...errors },
      },
    },
    async (req): Promise<LeavePage> =>
      withTenant(db, req.user.org, async (tx) => {
        const c = req.user;
        const p = await placeOf(tx, c, req.params.locationId);
        const today = todayAt(p);
        const policies = await policiesOf(tx, p.businessId);
        const mine = await mineOf(tx, c);
        const seesAll = forOthers(c) || has(c, 'payroll:run');
        const everyone = await peopleAt(tx, p);
        const people = seesAll ? everyone : everyone.filter((x) => mine.has(x.id));
        if (!seesAll)
          for (const id of mine)
            if (!people.some((x) => x.id === id))
              people.push({ id, name: (await namesOf(tx, [id])).get(id) ?? 'You' });
        const ids = people.map((x) => x.id);
        const balance = await balancesOf(tx, p.businessId, ids, policies, today);
        const rows = ids.length
          ? await tx
              .select()
              .from(leaveRequests)
              .where(
                and(
                  eq(leaveRequests.locationId, p.id),
                  inArray(leaveRequests.membershipId, ids),
                  or(
                    eq(leaveRequests.status, 'pending'),
                    and(eq(leaveRequests.status, 'approved'), gte(leaveRequests.endsOn, today)),
                  ),
                ),
              )
              .orderBy(asc(leaveRequests.startsOn), asc(leaveRequests.createdAt))
          : [];
        const requests = await dtos(tx, c, rows, today);
        const active = policies.filter((x) => x.isActive);
        return {
          locationId: p.id,
          locationName: p.name,
          businessId: p.businessId,
          today,
          policies: policies.map(policyDto),
          people: people.map((x) => ({
            membershipId: x.id,
            name: x.name,
            isYou: mine.has(x.id),
            balances: active.map((pol) => balance(x.id, pol)),
          })),
          pending: requests.filter((r) => r.status === 'pending'),
          upcoming: requests.filter((r) => r.status === 'approved'),
          canApprove: canApprove(c),
          canApproveOwn: canApprove(c) && isOwner(c),
          canRequestForOthers: forOthers(c),
          canManagePolicies: has(c, 'payroll:run') && !c.bid,
        };
      }),
  );

  app.get(
    '/locations/:locationId/leave-preview',
    {
      preHandler: signedIn,
      schema: {
        tags: ['staff'],
        summary:
          'Before asking for leave: rota shifts on those days, their hours, and the balance left',
        security: bearer,
        params: z.object({ locationId: uuidSchema }),
        querystring: leavePreviewQuerySchema,
        response: { 200: leavePreviewSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const c = req.user;
        const p = await placeOf(tx, c, req.params.locationId);
        const q = req.query;
        if (!forOthers(c) && !(await mineOf(tx, c)).has(q.membershipId))
          throw forbidden('You may only ask for your own leave', 'NOT_YOURS');
        const shifts =
          q.endsOn < q.startsOn
            ? []
            : await shiftsOn(tx, p.businessId, q.membershipId, q.startsOn, q.endsOn);
        const planned = shifts.map(({ s, locationName }) => ({
          tradingDay: s.tradingDay,
          plannedSeconds: plannedSeconds({
            startsAt: s.startsAt.toISOString(),
            endsAt: s.endsAt.toISOString(),
            breakMinutes: s.breakMinutes,
          }),
          locationName,
        }));
        let availableSeconds: number | null = null;
        if (q.policyId) {
          const policies = await policiesOf(tx, p.businessId);
          const policy = policies.find((x) => x.id === q.policyId);
          if (!policy) throw notFound('Leave policy not found');
          availableSeconds = (
            await balancesOf(tx, p.businessId, [q.membershipId], policies, todayAt(p))
          )(q.membershipId, policy).availableSeconds;
        }
        return {
          shifts: planned,
          suggestedSeconds: planned.reduce((n, x) => n + x.plannedSeconds, 0),
          availableSeconds,
        };
      }),
  );

  /** A Tably-kept balance must cover the request with the others waiting or approved. */
  async function checkBalance(
    tx: Tx,
    row: Pick<
      RequestRow,
      'id' | 'businessId' | 'membershipId' | 'policyId' | 'startsOn' | 'seconds'
    >,
    today: string,
  ) {
    const policies = await policiesOf(tx, row.businessId);
    const policy = policies.find((x) => x.id === row.policyId)!;
    if (policy.trackedBy !== 'tably') return;
    const waiting = await tx
      .select()
      .from(leaveRequests)
      .where(
        and(
          eq(leaveRequests.membershipId, row.membershipId),
          eq(leaveRequests.policyId, row.policyId),
          eq(leaveRequests.status, 'pending'),
          ne(leaveRequests.id, row.id),
        ),
      );
    const left = (await balancesOf(tx, row.businessId, [row.membershipId], policies, today))(
      row.membershipId,
      policy,
      [row, ...waiting].map((r) => ({
        day: r.startsOn,
        kind: 'taken' as const,
        seconds: r.seconds,
      })),
    ).availableSeconds!;
    if (left < 0)
      throw new AppError(
        409,
        'NOT_ENOUGH_LEAVE',
        `Not enough ${policy.name.toLowerCase()} left: ${(-left / 3600).toFixed(2)} h short`,
        { shortSeconds: -left },
      );
  }

  app.post(
    '/locations/:locationId/leave-requests',
    {
      preHandler: signedIn,
      schema: {
        tags: ['staff'],
        summary:
          'Ask for leave: your own, or for someone else with staff:manage or time:approve; waits for an approver',
        security: bearer,
        params: z.object({ locationId: uuidSchema }),
        body: leaveRequestInputSchema,
        response: { 201: leaveRequestSchema, ...errors },
      },
    },
    async (req, reply) => {
      try {
        const out = await withTenant(db, req.user.org, async (tx) => {
          const c = req.user;
          const p = await placeOf(tx, c, req.params.locationId);
          const b = req.body;
          const mine = await mineOf(tx, c);
          if (!mine.has(b.membershipId) && !forOthers(c))
            throw forbidden('You may only ask for your own leave', 'NOT_YOURS');
          const [person] = await tx
            .select({ id: memberships.id })
            .from(memberships)
            .where(and(eq(memberships.id, b.membershipId), eq(memberships.isActive, true)));
          if (!person) throw notFound('Person not found');
          const [policy] = await tx
            .select()
            .from(leavePolicies)
            .where(
              and(eq(leavePolicies.id, b.policyId), eq(leavePolicies.businessId, p.businessId)),
            );
          if (!policy) throw notFound('Leave policy not found');
          if (!policy.isActive) throw conflict('That leave policy is archived', 'POLICY_ARCHIVED');
          // One person's requests queue, so two overlapping ones cannot both pass the check.
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtext(${`leave:${b.membershipId}`}))`,
          );
          const [overlap] = await tx
            .select({ id: leaveRequests.id })
            .from(leaveRequests)
            .where(
              and(
                eq(leaveRequests.membershipId, b.membershipId),
                inArray(leaveRequests.status, ['pending', 'approved']),
                lte(leaveRequests.startsOn, b.endsOn),
                gte(leaveRequests.endsOn, b.startsOn),
              ),
            );
          if (overlap) throw conflict('That overlaps leave already asked for', 'LEAVE_OVERLAPS');
          const values = {
            orgId: c.org,
            businessId: p.businessId,
            locationId: p.id,
            membershipId: b.membershipId,
            policyId: b.policyId,
            startsOn: b.startsOn,
            endsOn: b.endsOn,
            seconds: b.seconds,
            note: b.note ?? null,
            requestedByMembershipId: c.mid,
            requestedByName: await nameOf(tx, c.sub),
          };
          await checkBalance(
            tx,
            { id: '00000000-0000-0000-0000-000000000000', ...values },
            todayAt(p),
          );
          const [row] = await tx.insert(leaveRequests).values(values).returning();
          return (await dtos(tx, c, [row!], todayAt(p)))[0]!;
        });
        return reply.code(201).send(out);
      } catch (e) {
        throw lockedFrom(e) ?? e;
      }
    },
  );

  app.post(
    '/leave-requests/:id/approve',
    {
      preHandler: approve,
      schema: {
        tags: ['staff'],
        summary:
          'Approve leave (time:approve; never your own unless an owner, recorded): the person comes off their rota shifts',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        response: { 200: leaveDecisionSchema, ...errors },
      },
    },
    async (req) => {
      try {
        return await withTenant(db, req.user.org, async (tx) => {
          const c = req.user;
          const { row, place } = await requestFor(tx, c, req.params.id);
          if (row.status !== 'pending')
            throw conflict('This request is already decided', 'DECIDED');
          const own = (await mineOf(tx, c)).has(row.membershipId);
          if (own && !isOwner(c))
            throw forbidden('Another approver must approve your own leave', 'OWN_TIME');
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtext(${`leave:${row.membershipId}`}))`,
          );
          await checkBalance(tx, row, todayAt(place));
          const shifts = await shiftsOn(
            tx,
            row.businessId,
            row.membershipId,
            row.startsOn,
            row.endsOn,
          );
          const open = shifts.filter(({ s }) => s.jobRoleId).map(({ s }) => s.id);
          const gone = shifts.filter(({ s }) => !s.jobRoleId).map(({ s }) => s.id);
          if (open.length)
            await tx
              .update(rotaShifts)
              .set({ membershipId: null, updatedAt: new Date() })
              .where(inArray(rotaShifts.id, open));
          if (gone.length) await tx.delete(rotaShifts).where(inArray(rotaShifts.id, gone));
          const [decided] = await tx
            .update(leaveRequests)
            .set({
              status: 'approved',
              decidedByMembershipId: c.mid,
              decidedByName: await nameOf(tx, c.sub),
              decidedAt: new Date(),
              selfApproved: own,
              openedShifts: open.length,
            })
            .where(eq(leaveRequests.id, row.id))
            .returning();
          return {
            request: (await dtos(tx, c, [decided!], todayAt(place)))[0]!,
            openedShifts: open.length,
            removedShifts: gone.length,
          };
        });
      } catch (e) {
        throw lockedFrom(e) ?? e;
      }
    },
  );

  app.post(
    '/leave-requests/:id/reject',
    {
      preHandler: approve,
      schema: {
        tags: ['staff'],
        summary: 'Reject leave waiting (time:approve), with a reason',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        body: leaveRejectSchema,
        response: { 200: leaveRequestSchema, ...errors },
      },
    },
    async (req) => {
      try {
        return await withTenant(db, req.user.org, async (tx) => {
          const c = req.user;
          const { row, place } = await requestFor(tx, c, req.params.id);
          if (row.status !== 'pending')
            throw conflict('This request is already decided', 'DECIDED');
          const [decided] = await tx
            .update(leaveRequests)
            .set({
              status: 'rejected',
              decidedByMembershipId: c.mid,
              decidedByName: await nameOf(tx, c.sub),
              decidedAt: new Date(),
              rejectReason: req.body.reason,
            })
            .where(eq(leaveRequests.id, row.id))
            .returning();
          return (await dtos(tx, c, [decided!], todayAt(place)))[0]!;
        });
      } catch (e) {
        throw lockedFrom(e) ?? e;
      }
    },
  );

  app.post(
    '/leave-requests/:id/cancel',
    {
      preHandler: signedIn,
      schema: {
        tags: ['staff'],
        summary:
          'Cancel leave waiting or approved: the person it is for, or an approver (shifts opened up stay open)',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        response: { 200: leaveRequestSchema, ...errors },
      },
    },
    async (req) => {
      try {
        return await withTenant(db, req.user.org, async (tx) => {
          const c = req.user;
          const { row, place } = await requestFor(tx, c, req.params.id);
          if (!(await mineOf(tx, c)).has(row.membershipId) && !canApprove(c))
            throw forbidden('Only they or an approver may cancel it', 'NOT_YOURS');
          if (row.status !== 'pending' && row.status !== 'approved')
            throw conflict('This request is already closed', 'DECIDED');
          const [done] = await tx
            .update(leaveRequests)
            .set({
              status: 'cancelled',
              cancelledByName: await nameOf(tx, c.sub),
              cancelledAt: new Date(),
            })
            .where(eq(leaveRequests.id, row.id))
            .returning();
          return (await dtos(tx, c, [done!], todayAt(place)))[0]!;
        });
      } catch (e) {
        throw lockedFrom(e) ?? e;
      }
    },
  );
};
