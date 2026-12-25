import { schema } from '@tably/db/pg';
import { tradingDay, type LeaveKind, type MyLeave, type LeaveStatus } from '@tably/domain';
import { leaveBalance, plannedSeconds, workedSeconds, type LeaveEvent } from '@tably/labour';
import { and, asc, eq, gte, inArray, isNotNull, lte, ne, or, sql } from 'drizzle-orm';

import { conflict } from '../authz';
import type { Tx } from '../db';
import { AppError, notFound } from '../errors';

const {
  leaveAdjustments,
  leavePolicies,
  leaveRequests,
  locations,
  rotaShifts,
  timeBreaks,
  timeEntries,
} = schema;

type PolicyRow = typeof leavePolicies.$inferSelect;
type RequestRow = typeof leaveRequests.$inferSelect;

/* Leave balances and asking for leave, shared by HQ (`routes/leave.ts`) and the terminal (`routes/terminal-leave.ts`). */

export async function policiesOf(tx: Tx, businessId: string) {
  return tx
    .select()
    .from(leavePolicies)
    .where(eq(leavePolicies.businessId, businessId))
    .orderBy(asc(leavePolicies.name));
}

/** Worked seconds per person and trading day, across the business (clocked-out entries). */
export async function workedOf(tx: Tx, businessId: string, people: string[]) {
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
export async function balancesOf(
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
export async function shiftsOn(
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

/** A Tably-kept balance must cover the request with the others waiting or approved. */
export async function checkBalance(
  tx: Tx,
  row: Pick<RequestRow, 'id' | 'businessId' | 'membershipId' | 'policyId' | 'startsOn' | 'seconds'>,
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

export interface LeaveAsk {
  /** From the tablet: sent again after a lost answer, it is the same request. */
  id?: string;
  orgId: string;
  businessId: string;
  locationId: string;
  membershipId: string;
  policyId: string;
  startsOn: string;
  endsOn: string;
  seconds: number;
  note: string | null;
  requestedByMembershipId: string;
  requestedByName: string;
  /** The location's trading day now. */
  today: string;
}

/** A request waiting for an approver: an active policy, no overlap with other leave, and enough of a Tably-kept balance. */
export async function askForLeave(tx: Tx, { id, today, ...values }: LeaveAsk): Promise<RequestRow> {
  // One person's requests queue, so two overlapping ones cannot both pass the check.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`leave:${values.membershipId}`}))`);
  if (id) {
    const [same] = await tx.select().from(leaveRequests).where(eq(leaveRequests.id, id));
    if (same) {
      if (
        same.membershipId === values.membershipId &&
        same.policyId === values.policyId &&
        same.startsOn === values.startsOn &&
        same.endsOn === values.endsOn
      )
        return same;
      throw conflict('That id belongs to another request', 'ID_TAKEN');
    }
  }
  const [policy] = await tx
    .select()
    .from(leavePolicies)
    .where(
      and(eq(leavePolicies.id, values.policyId), eq(leavePolicies.businessId, values.businessId)),
    );
  if (!policy) throw notFound('Leave policy not found');
  if (!policy.isActive) throw conflict('That leave policy is archived', 'POLICY_ARCHIVED');
  const [overlap] = await tx
    .select({ id: leaveRequests.id })
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.membershipId, values.membershipId),
        inArray(leaveRequests.status, ['pending', 'approved']),
        lte(leaveRequests.startsOn, values.endsOn),
        gte(leaveRequests.endsOn, values.startsOn),
      ),
    );
  if (overlap) throw conflict('That overlaps leave already asked for', 'LEAVE_OVERLAPS');
  await checkBalance(tx, { id: '00000000-0000-0000-0000-000000000000', ...values }, today);
  const [row] = await tx
    .insert(leaveRequests)
    .values({ ...(id ? { id } : {}), ...values })
    .returning();
  return row!;
}

/** How long a rejected request stays on the person's list. */
const REJECTED_DAYS = 30;

/** One person's own leave, for the terminal: what they may ask for, what is left, their requests, the rota on the days chosen. */
export async function myLeave(
  tx: Tx,
  place: Pick<typeof locations.$inferSelect, 'businessId' | 'timezone' | 'dayRolloverHour'>,
  membershipId: string,
  days: { startsOn?: string; endsOn?: string },
): Promise<MyLeave> {
  const today = tradingDay(new Date(), place.timezone, place.dayRolloverHour);
  const policies = await policiesOf(tx, place.businessId);
  const balance = await balancesOf(tx, place.businessId, [membershipId], policies, today);
  const rows = await tx
    .select()
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.membershipId, membershipId),
        eq(leaveRequests.businessId, place.businessId),
        or(
          eq(leaveRequests.status, 'pending'),
          and(eq(leaveRequests.status, 'approved'), gte(leaveRequests.endsOn, today)),
          and(
            eq(leaveRequests.status, 'rejected'),
            gte(leaveRequests.decidedAt, new Date(Date.now() - REJECTED_DAYS * 86_400_000)),
          ),
        ),
      ),
    )
    .orderBy(asc(leaveRequests.startsOn), asc(leaveRequests.createdAt));
  const { startsOn, endsOn } = days;
  const shifts =
    startsOn && endsOn && endsOn >= startsOn
      ? await shiftsOn(tx, place.businessId, membershipId, startsOn, endsOn)
      : [];
  return {
    today,
    policies: policies
      .filter((p) => p.isActive)
      .map((p) => {
        const b = balance(membershipId, p);
        return {
          id: p.id,
          name: p.name,
          kind: p.kind as LeaveKind,
          availableSeconds: b.availableSeconds,
          reportedOn: b.reportedOn,
        };
      }),
    requests: rows.map((r) => ({
      id: r.id,
      policyName: policies.find((p) => p.id === r.policyId)?.name ?? '',
      startsOn: r.startsOn,
      endsOn: r.endsOn,
      seconds: r.seconds,
      status: r.status as LeaveStatus,
      rejectReason: r.rejectReason,
    })),
    rota: {
      shifts: shifts.length,
      seconds: shifts.reduce(
        (n, { s }) =>
          n +
          plannedSeconds({
            startsAt: s.startsAt.toISOString(),
            endsAt: s.endsAt.toISOString(),
            breakMinutes: s.breakMinutes,
          }),
        0,
      ),
    },
  };
}
