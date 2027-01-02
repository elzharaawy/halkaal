import {
  errorResponseSchema,
  methodsShown,
  netTaken,
  paymentCheckState,
  paymentListQuerySchema,
  paymentListSchema,
  uuidSchema,
  type PaymentList,
  type PaymentRow,
  type PaymentTotal,
} from '@tably/domain';
import { sql, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { checksOf } from '../cash/control';
import { withTenant, type Db } from '../db';
import { loadSalesSummary } from '../reports/sales';
import { scopeOf } from './reports';

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
};

const list = (values: readonly SQL[]) => sql.join([...values], sql`, `);

/**
 * The payments list (HQ > Reports > Payments). A payment counts on the day of its bill's sale entry and a refund on the
 * day of its own, exactly as the sales report has them (`reports/sales.ts`), so the totals agree and are checked against
 * it. Payments of a bill not paid in full yet are listed on the trading day they were taken, outside the totals.
 */
export const paymentListRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.get(
    '/businesses/:businessId/payments',
    {
      preHandler: app.requirePermission('reports:read'),
      schema: {
        tags: ['reports'],
        summary: 'Every payment and refund of a range of trading days, with totals by method',
        security: [{ bearerAuth: [] }],
        params: z.object({ businessId: uuidSchema }),
        querystring: paymentListQuerySchema,
        response: { 200: paymentListSchema, ...errors },
      },
    },
    async (req): Promise<PaymentList> =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const { from, to, kind, method, membershipId, check, offset, limit } = req.query;
        const places = await scopeOf(tx, req.user, businessId, req.query);
        const at = list(places.map((l) => sql`${l.id}::uuid`));
        const posted = (source: 'order' | 'refund', join: SQL) => sql`
          select p.*, je.entry_date as day, je.late_of, false as bill_open
          from journal_entries je
          join payments p on p.kind = ${source === 'order' ? 'payment' : 'refund'} and ${join} =
            case when je.source_type = ${source} then je.source_id::uuid end
          where je.business_id = ${businessId} and je.source_type = ${source}
            and je.location_id in (${at}) and je.entry_date between ${from} and ${to}`;
        const all = sql`(
          ${posted('order', sql`p.order_id`)}
          union all
          ${posted('refund', sql`p.id`)}
          union all
          select * from (
            select p.*, ((p.created_at at time zone l.timezone)
                - make_interval(hours => l.day_rollover_hour))::date as day,
              null::date as late_of, true as bill_open
            from orders o
            join payments p on p.order_id = o.id and p.kind = 'payment'
            join locations l on l.id = o.location_id
            where o.location_id in (${at}) and o.status = 'open'
          ) waiting where day between ${from} and ${to}
        ) x`;
        const filters = [
          kind ? sql`x.kind = ${kind}` : null,
          method ? sql`x.method = ${method}` : null,
          membershipId ? sql`x.taken_by_membership_id = ${membershipId}::uuid` : null,
          check
            ? sql`x.to_check and ${check} = case
                when exists (select 1 from payment_checks c
                  where c.payment_id = x.id and c.outcome = 'confirmed') then 'confirmed'
                when exists (select 1 from payment_checks c where c.payment_id = x.id) then 'problem'
                else 'to_check' end`
            : null,
        ].filter((f): f is SQL => f !== null);
        const where = filters.length ? sql`where ${sql.join(filters, sql` and `)}` : sql``;

        const sums = await tx.execute<{
          kind: string;
          method: string;
          bill_open: boolean;
          n: string;
          amount: string;
          tip: string;
        }>(sql`
          select x.kind, x.method, x.bill_open, count(*) as n, sum(x.amount_minor) as amount,
            sum(x.tip_minor) as tip
          from ${all} ${where} group by 1, 2, 3`);
        const page = await tx.execute<{
          id: string;
          day: string;
          at: string;
          timezone: string;
          order_id: string;
          order_number: number;
          location_name: string;
          kind: PaymentRow['kind'];
          method: PaymentRow['method'];
          taken_by_name: string;
          amount_minor: string;
          tip_minor: string;
          reference: string | null;
          label: string | null;
          reason: string | null;
          approved_by_name: string | null;
          bill_open: boolean;
          late_of: string | null;
          to_check: boolean;
        }>(sql`
          select x.id, x.day::text as day, to_char(x.created_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at, l.timezone, x.order_id, o.order_number,
            l.name as location_name, x.kind, x.method, x.taken_by_name, x.amount_minor, x.tip_minor,
            x.reference, x.label, x.reason, x.approved_by_name, x.bill_open, x.late_of::text as late_of, x.to_check
          from ${all}
          join orders o on o.id = x.order_id
          join locations l on l.id = x.location_id
          ${where}
          order by x.day desc, x.created_at desc, x.id desc
          limit ${limit} offset ${offset}`);
        const checks = await checksOf(
          tx,
          page.rows.filter((r) => r.to_check).map((r) => r.id),
        );
        const staff = await tx.execute<{ id: string; name: string }>(sql`
          select x.taken_by_membership_id as id, max(x.taken_by_name) as name
          from ${all} group by 1 order by 2`);

        const totals = methodsShown((m) => sums.rows.some((r) => r.method === m)).map(
          (m): PaymentTotal => {
            const of = (k: PaymentRow['kind']) =>
              sums.rows.find((r) => r.method === m && r.kind === k && !r.bill_open);
            const [paid, back] = [of('payment'), of('refund')];
            return {
              method: m,
              payments: Number(paid?.n ?? 0),
              amountMinor: Number(paid?.amount ?? 0),
              tipMinor: Number(paid?.tip ?? 0),
              refunds: Number(back?.n ?? 0),
              refundedMinor: Number(back?.amount ?? 0) + Number(back?.tip ?? 0),
            };
          },
        );
        const open = sums.rows.filter((r) => r.bill_open);

        let matchesSales: boolean | null = null;
        if (filters.length === 0) {
          const s = await loadSalesSummary(tx, { businessId, locations: places, from, to });
          // An invoice is paid later, on the customer's account.
          const invoiced = s.byChannel?.find((c) => c.channel === 'invoice')?.grossMinor ?? 0;
          const taken = (rows: readonly PaymentTotal[]) =>
            rows.reduce((n, t) => n + netTaken(t), 0);
          matchesSales =
            totals.every((t) => {
              const paid = s.totals.payments.find((p) => p.method === t.method);
              const back = s.totals.refunds.byMethod.find((p) => p.method === t.method);
              return (
                (paid?.count ?? 0) === t.payments &&
                (paid?.amountMinor ?? 0) === t.amountMinor &&
                (paid?.tipMinor ?? 0) === t.tipMinor &&
                (back?.count ?? 0) === t.refunds &&
                (back?.amountMinor ?? 0) === t.refundedMinor
              );
            }) && taken(totals) === s.netMinor + s.taxMinor + s.tipsMinor - invoiced;
        }
        return {
          businessId,
          locations: places.map((l) => ({ id: l.id, name: l.name })),
          from,
          to,
          rows: page.rows.map((r): PaymentRow => ({
            id: r.id,
            day: r.day,
            at: r.at,
            timezone: r.timezone,
            orderId: r.order_id,
            orderNumber: Number(r.order_number),
            locationName: r.location_name,
            kind: r.kind,
            method: r.method,
            staffName: r.taken_by_name,
            amountMinor: Number(r.amount_minor),
            tipMinor: Number(r.tip_minor),
            reference: r.reference,
            detail: r.kind === 'refund' ? r.reason : r.label,
            approvedByName: r.approved_by_name,
            billOpen: r.bill_open,
            lateOf: r.late_of,
            check: paymentCheckState(r.to_check, checks.get(r.id) ?? []),
          })),
          total: sums.rows.reduce((n, r) => n + Number(r.n), 0),
          offset,
          limit,
          totals,
          open: {
            count: open.reduce((n, r) => n + Number(r.n), 0),
            amountMinor: open.reduce((n, r) => n + Number(r.amount) + Number(r.tip), 0),
          },
          matchesSales,
          staff: staff.rows,
        };
      }),
  );
};
