import { schema } from '@tably/db/pg';
import {
  daysBetween,
  employedDays,
  errorResponseSchema,
  labourReportQuerySchema,
  labourReportSchema,
  salaryForDays,
  salesPerLabourHour,
  uuidSchema,
  type LabourReport,
} from '@tably/domain';
import { grossEstimate, labourPpm, plannedSeconds } from '@tably/labour';
import { and, eq, gte, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AccessClaims } from '../auth/claims';
import { withTenant, type Db, type Tx } from '../db';
import { scopeOf } from './reports';
import { targetOf } from './rota';
import { timeSheetOf } from './timesheets';

/*
 * The labour report (phase 6 slice 8): hours and labour cost by job role, day and location against net sales from the
 * books, and the published rota's hours beside the hours worked. `reports:read`, following the member's scope like the
 * sales reports. Cost is at people's own rates (and salaries) only for `payroll:run`; everyone else gets each hour at
 * its job role's standard rate and no salaries, the rota's rule, so a job role with one person never shows their rate.
 */

const { jobRoles, locations, memberships, rotaShifts, staffProfiles } = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];

type Place = typeof locations.$inferSelect;

/** Revenue of the entries of sales and refunds, invoices and credit notes, per location and trading day (what the books say was sold). */
async function salesByDay(tx: Tx, businessId: string, places: Place[], from: string, to: string) {
  const out = new Map<string, number>();
  if (places.length === 0) return out;
  const ids = sql.join(
    places.map((p) => sql`${p.id}::uuid`),
    sql`, `,
  );
  const rows = await tx.execute<{ location_id: string; day: string; net: string | null }>(sql`
    select je.location_id, je.entry_date::text as day,
      sum(jl.credit_minor - jl.debit_minor) as net
    from journal_entries je
    join journal_lines jl on jl.entry_id = je.id
    join accounts a on a.id = jl.account_id
    where je.business_id = ${businessId}
      and je.source_type in ('order', 'refund', 'invoice', 'credit_note')
      and a.type = 'revenue'
      and je.location_id in (${ids})
      and je.entry_date between ${from} and ${to}
    group by je.location_id, je.entry_date`);
  for (const r of rows.rows) out.set(`${r.location_id}:${r.day}`, Number(r.net ?? 0));
  return out;
}

interface Tally {
  seconds: number;
  overtimeSeconds: number;
  unpricedSeconds: number;
  costMinor: number;
  rotaSeconds: number;
}
const tally = (): Tally => ({
  seconds: 0,
  overtimeSeconds: 0,
  unpricedSeconds: 0,
  costMinor: 0,
  rotaSeconds: 0,
});

export async function labourReport(
  tx: Tx,
  c: AccessClaims,
  businessId: string,
  q: { from: string; to: string; locationId?: string | undefined },
): Promise<LabourReport> {
  const places = await scopeOf(tx, c, businessId, q);
  const { from, to } = q;
  const payRates = c.perms.includes('payroll:run');
  const roles = await tx
    .select({ id: jobRoles.id, name: jobRoles.name, rate: jobRoles.defaultRateMinor })
    .from(jobRoles)
    .where(eq(jobRoles.businessId, businessId));
  const roleBy = new Map(roles.map((r) => [r.id, r]));
  const byRole = new Map<string, Tally & { jobRoleId: string | null; name: string }>();
  const roleTally = (id: string | null) => {
    const key = id ?? 'none';
    let t = byRole.get(key);
    if (!t) {
      t = { ...tally(), jobRoleId: id, name: (id && roleBy.get(id)?.name) || 'No job role' };
      byRole.set(key, t);
    }
    return t;
  };
  const days = daysBetween(from, to);
  const byDay = new Map(days.map((d) => [d, tally()]));
  const byPlace = new Map(places.map((p) => [p.id, tally()]));

  // Worked time: the timesheet's maths (rounding, breaks, overtime over whole workweeks at every location).
  const range = { startsOn: from, endsOn: to } as Parameters<typeof timeSheetOf>[2];
  for (const place of places) {
    const sheet = await timeSheetOf(tx, place, range, payRates);
    for (const e of sheet.entries) {
      const role = e.row.jobRoleId ? roleBy.get(e.row.jobRoleId) : undefined;
      const overtime = e.split.overtimeSeconds + e.split.doubleTimeSeconds;
      const cost = payRates
        ? e.gross
        : role?.rate != null
          ? grossEstimate(e.split, role.rate)
          : null;
      for (const t of [
        roleTally(e.row.jobRoleId),
        byDay.get(e.row.tradingDay),
        byPlace.get(place.id),
      ]) {
        if (!t) continue;
        t.seconds += e.worked;
        t.overtimeSeconds += overtime;
        if (cost === null) t.unpricedSeconds += e.worked;
        else t.costMinor += cost;
      }
    }
  }

  // The published rota's hours (shifts with a person), beside the hours worked.
  const shifts = await tx
    .select()
    .from(rotaShifts)
    .where(
      and(
        inArray(
          rotaShifts.locationId,
          places.map((p) => p.id),
        ),
        gte(rotaShifts.tradingDay, from),
        lte(rotaShifts.tradingDay, to),
        isNotNull(rotaShifts.membershipId),
        isNotNull(rotaShifts.publishedAt),
      ),
    );
  for (const s of shifts) {
    const secs = plannedSeconds({
      startsAt: s.startsAt.toISOString(),
      endsAt: s.endsAt.toISOString(),
      breakMinutes: s.breakMinutes,
    });
    roleTally(s.jobRoleId).rotaSeconds += secs;
    const d = byDay.get(s.tradingDay);
    if (d) d.rotaSeconds += secs;
  }

  // Salaried staff (payroll only): the yearly salary over the days employed in the range, at their home location;
  // someone with no home location counts only when the report covers every location of the business.
  let salaried: LabourReport['salaried'] = null;
  if (payRates) {
    const all = await tx
      .select({ id: locations.id })
      .from(locations)
      .where(eq(locations.businessId, businessId));
    const whole = all.length === places.length;
    const people = await tx
      .select({
        salary: staffProfiles.salaryMinor,
        home: staffProfiles.homeLocationId,
        startedOn: staffProfiles.startedOn,
        endedOn: staffProfiles.endedOn,
      })
      .from(staffProfiles)
      .innerJoin(memberships, eq(memberships.id, staffProfiles.membershipId))
      .where(
        and(
          eq(staffProfiles.businessId, businessId),
          eq(staffProfiles.employmentType, 'salaried'),
          isNotNull(staffProfiles.salaryMinor),
          or(
            isNull(memberships.deactivatedAt),
            gte(memberships.deactivatedAt, new Date(`${from}T00:00:00Z`)),
          ),
        ),
      );
    let count = 0;
    let cost = 0;
    for (const p of people) {
      const here = p.home ? byPlace.has(p.home) : whole;
      if (!here) continue;
      const share = salaryForDays(p.salary ?? 0, employedDays({ from, to }, p));
      if (share <= 0) continue;
      count += 1;
      cost += share;
      if (p.home) byPlace.get(p.home)!.costMinor += share;
    }
    salaried = { people: count, costMinor: cost, salesPpm: null };
  }

  const sales = await salesByDay(tx, businessId, places, from, to);
  const salesOfDay = (d: string) =>
    places.reduce((n, p) => n + (sales.get(`${p.id}:${d}`) ?? 0), 0);
  const salesOfPlace = (id: string) => days.reduce((n, d) => n + (sales.get(`${id}:${d}`) ?? 0), 0);
  const netSales = days.reduce((n, d) => n + salesOfDay(d), 0);

  const roleRows = [...byRole.values()];
  const sum = (f: (t: Tally) => number) => roleRows.reduce((n, t) => n + f(t), 0);
  const hourlyCost = sum((t) => t.costMinor);
  const salariedCost = salaried?.costMinor ?? null;
  const cost = hourlyCost + (salariedCost ?? 0);
  const seconds = sum((t) => t.seconds);
  if (salaried) salaried.salesPpm = labourPpm(salaried.costMinor, netSales);
  const targets = new Map<string, number>();
  for (const p of places) targets.set(p.id, await targetOf(tx, p.id));
  const targetValues = [...new Set(targets.values())];

  return {
    businessId,
    from,
    to,
    locations: places.map((p) => ({ id: p.id, name: p.name })),
    costBasis: payRates ? 'pay_rates' : 'standard_rates',
    totals: {
      seconds,
      overtimeSeconds: sum((t) => t.overtimeSeconds),
      unpricedSeconds: sum((t) => t.unpricedSeconds),
      hourlyCostMinor: hourlyCost,
      salariedCostMinor: salariedCost,
      costMinor: cost,
      rotaSeconds: sum((t) => t.rotaSeconds),
      netSalesMinor: netSales,
      labourPpm: labourPpm(cost, netSales),
      salesPerLabourHourMinor: salesPerLabourHour(netSales, seconds),
      targetPpm: targetValues.length === 1 ? targetValues[0]! : null,
    },
    byRole: roleRows
      .map((t) => ({
        jobRoleId: t.jobRoleId,
        name: t.name,
        seconds: t.seconds,
        overtimeSeconds: t.overtimeSeconds,
        unpricedSeconds: t.unpricedSeconds,
        costMinor: t.costMinor,
        salesPpm: labourPpm(t.costMinor, netSales),
        rotaSeconds: t.rotaSeconds,
      }))
      .sort((a, b) => b.seconds - a.seconds || a.name.localeCompare(b.name)),
    salaried,
    byDay: days.map((d) => {
      const t = byDay.get(d)!;
      const net = salesOfDay(d);
      return {
        day: d,
        seconds: t.seconds,
        costMinor: t.costMinor,
        netSalesMinor: net,
        labourPpm: labourPpm(t.costMinor, net),
        rotaSeconds: t.rotaSeconds,
      };
    }),
    byLocation: places.map((p) => {
      const t = byPlace.get(p.id)!;
      const net = salesOfPlace(p.id);
      return {
        locationId: p.id,
        name: p.name,
        seconds: t.seconds,
        overtimeSeconds: t.overtimeSeconds,
        costMinor: t.costMinor,
        netSalesMinor: net,
        labourPpm: labourPpm(t.costMinor, net),
        targetPpm: targets.get(p.id)!,
      };
    }),
  };
}

export const labourReportRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.get(
    '/businesses/:businessId/labour-report',
    {
      preHandler: app.requirePermission('reports:read'),
      schema: {
        tags: ['reports'],
        summary:
          'Labour cost and hours by job role, day and location against net sales from the books; rota hours beside them',
        security: bearer,
        params: z.object({ businessId: uuidSchema }),
        querystring: labourReportQuerySchema,
        response: { 200: labourReportSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, (tx) =>
        labourReport(tx, req.user, req.params.businessId, req.query),
      ),
  );
};
