import { schema } from '@tably/db/pg';
import { type LeaveKind } from '@tably/domain';
import { leaveSecondsIn } from '@tably/labour';
import { and, eq, gte, inArray, lte } from 'drizzle-orm';
import type { Tx } from '../db';

const { leavePolicies, leaveRequests } = schema;

/** Leave on a rota week at a location: approved and waiting, one row per person and day (for the grid). */
export async function rotaLeave(
  tx: Tx,
  businessId: string,
  people: string[],
  from: string,
  to: string,
) {
  if (!people.length) return [];
  const rows = await tx
    .select({ r: leaveRequests, name: leavePolicies.name, kind: leavePolicies.kind })
    .from(leaveRequests)
    .innerJoin(leavePolicies, eq(leavePolicies.id, leaveRequests.policyId))
    .where(
      and(
        eq(leaveRequests.businessId, businessId),
        inArray(leaveRequests.membershipId, people),
        inArray(leaveRequests.status, ['pending', 'approved']),
        lte(leaveRequests.startsOn, to),
        gte(leaveRequests.endsOn, from),
      ),
    );
  const out: {
    membershipId: string;
    tradingDay: string;
    policyName: string;
    kind: LeaveKind;
    status: 'pending' | 'approved';
  }[] = [];
  for (const { r, name, kind } of rows)
    for (
      let t = Date.parse(`${r.startsOn > from ? r.startsOn : from}T00:00:00Z`);
      t <= Date.parse(`${r.endsOn < to ? r.endsOn : to}T00:00:00Z`);
      t += 86_400_000
    )
      out.push({
        membershipId: r.membershipId,
        tradingDay: new Date(t).toISOString().slice(0, 10),
        policyName: name,
        kind: kind as LeaveKind,
        status: r.status as 'pending' | 'approved',
      });
  return out;
}

/** Approved leave seconds per person and kind between two days (for timesheets and the pay run). */
export async function leaveSecondsBetween(tx: Tx, businessId: string, from: string, to: string) {
  const rows = await tx
    .select({ r: leaveRequests, kind: leavePolicies.kind })
    .from(leaveRequests)
    .innerJoin(leavePolicies, eq(leavePolicies.id, leaveRequests.policyId))
    .where(
      and(
        eq(leaveRequests.businessId, businessId),
        eq(leaveRequests.status, 'approved'),
        lte(leaveRequests.startsOn, to),
        gte(leaveRequests.endsOn, from),
      ),
    );
  /** Keyed `${membershipId}:${locationId}` (the location the leave was asked for at). */
  const out = new Map<string, Record<LeaveKind, number>>();
  for (const { r, kind } of rows) {
    const key = `${r.membershipId}:${r.locationId}`;
    const mine = out.get(key) ?? { pto: 0, sick: 0, unpaid: 0 };
    mine[kind as LeaveKind] += leaveSecondsIn(r, from, to);
    out.set(key, mine);
  }
  return out;
}
