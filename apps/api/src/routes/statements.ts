import { schema } from '@tably/db/pg';
import {
  balanceSheetQuerySchema,
  balanceSheetSchema,
  compareSpan,
  dayBefore,
  dayLabel,
  errorResponseSchema,
  profitLossQuerySchema,
  profitLossSchema,
  spanLabel,
  uuidSchema,
  type BalanceSheetReport,
  type ProfitLoss,
  type StatementColumn,
} from '@tably/domain';
import { balanceSheet, fiscalYearStart, profitAndLoss, type AccountMovement } from '@tably/ledger';
import { asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertBusinessWide } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { notFound } from '../errors';
import { movements, statementAccounts, type Span } from '../finance/statements';
import { lastFullCounts } from '../stock/audit';
import { readCosting } from '../stock/costing';

const { businesses, locations } = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const businessParam = z.object({ businessId: uuidSchema });

/**
 * The profit and loss and the balance sheet (phase 5 slice 6), both read from the journal: `finance:view`,
 * business-wide. The P&L compares with the span before or a year earlier, or splits by location; the balance sheet
 * shows the current year's result (from the business's fiscal year start) as a computed equity line.
 */
export const statementRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const view = app.requirePermission('finance:view');

  async function setup(tx: Tx, businessId: string) {
    const [biz] = await tx
      .select({ fiscalYearStartMonth: businesses.fiscalYearStartMonth })
      .from(businesses)
      .where(eq(businesses.id, businessId));
    if (!biz) throw notFound('Business not found');
    const places = await tx
      .select({ id: locations.id, name: locations.name })
      .from(locations)
      .where(eq(locations.businessId, businessId))
      .orderBy(asc(locations.name));
    return {
      fiscalYearStartMonth: biz.fiscalYearStartMonth,
      accounts: await statementAccounts(tx, businessId),
      places,
    };
  }

  app.get(
    '/businesses/:businessId/profit-loss',
    {
      preHandler: view,
      schema: {
        tags: ['finance'],
        summary:
          'Profit and loss for a span: compared with the span before or a year earlier, or by location',
        security: bearer,
        params: businessParam,
        querystring: profitLossQuerySchema,
        response: { 200: profitLossSchema, ...errors },
      },
    },
    async (req): Promise<ProfitLoss> => {
      const { businessId } = req.params;
      const q = req.query;
      assertBusinessWide(req.user, businessId);
      return withTenant(db, req.user.org, async (tx) => {
        const { accounts: chart, places } = await setup(tx, businessId);
        const { method } = await readCosting(tx, businessId);
        if (q.locationId && !places.some((p) => p.id === q.locationId))
          throw notFound('Location not found');
        const columns: StatementColumn[] = [];
        const spans: Span[] = [];
        const label = spanLabel(q.from, q.to);
        if (q.by === 'location') {
          for (const p of places) {
            columns.push({ key: p.id, label: p.name, from: q.from, to: q.to, locationId: p.id });
            spans.push({ from: q.from, to: q.to, locationId: p.id });
          }
          columns.push({
            key: 'business',
            label: 'Whole business',
            from: q.from,
            to: q.to,
            locationId: null,
          });
          spans.push({ from: q.from, to: q.to, locationId: null });
          columns.push({ key: 'total', label: 'Total', from: q.from, to: q.to, locationId: null });
          spans.push({ from: q.from, to: q.to });
        } else {
          const locationId = q.locationId ?? null;
          columns.push({ key: 'current', label, from: q.from, to: q.to, locationId });
          spans.push({
            from: q.from,
            to: q.to,
            ...(q.locationId ? { locationId: q.locationId } : {}),
          });
          if (q.compare !== 'none') {
            const before = compareSpan(q.from, q.to, q.compare);
            columns.push({
              key: q.compare,
              label: spanLabel(before.from, before.to),
              ...before,
              locationId,
            });
            spans.push({ ...before, ...(q.locationId ? { locationId: q.locationId } : {}) });
          }
        }
        const data: AccountMovement[][] = [];
        for (const s of spans) data.push(await movements(tx, businessId, s));
        let pnl = profitAndLoss(chart, data);
        if (q.by === 'location') {
          // Keep the whole-business column only when some entry has no location.
          const businessIndex = columns.findIndex((c) => c.key === 'business');
          const used = pnl.sections.some((s) =>
            s.rows.some((r) => r.amountsMinor[businessIndex] !== 0),
          );
          if (!used) {
            columns.splice(businessIndex, 1);
            data.splice(businessIndex, 1);
            pnl = profitAndLoss(chart, data);
          }
        }
        return {
          businessId,
          from: q.from,
          to: q.to,
          by: q.by,
          locationId: q.by === 'period' ? (q.locationId ?? null) : null,
          columns,
          sections: pnl.sections.map((s) => ({
            ...s,
            rows: [...s.rows].map((r) => ({
              ...r,
              accountIds: [...r.accountIds],
              amountsMinor: [...r.amountsMinor],
            })),
            totalMinor: [...s.totalMinor],
          })),
          revenueMinor: [...pnl.revenueMinor],
          grossProfitMinor: [...pnl.grossProfitMinor],
          operatingProfitMinor: [...pnl.operatingProfitMinor],
          netProfitMinor: [...pnl.netProfitMinor],
          fullCounts:
            method === 'audit'
              ? (await lastFullCounts(tx, businessId, q.to))
                  .filter((v) => !q.locationId || v.id === q.locationId)
                  .map((v) => ({ name: v.name, day: v.day }))
              : null,
        };
      });
    },
  );

  app.get(
    '/businesses/:businessId/balance-sheet',
    {
      preHandler: view,
      schema: {
        tags: ['finance'],
        summary: 'Balance sheet as of a day (consolidated), optionally compared with another day',
        security: bearer,
        params: businessParam,
        querystring: balanceSheetQuerySchema,
        response: { 200: balanceSheetSchema, ...errors },
      },
    },
    async (req): Promise<BalanceSheetReport> => {
      const { businessId } = req.params;
      const { asOf, compareTo } = req.query;
      assertBusinessWide(req.user, businessId);
      return withTenant(db, req.user.org, async (tx) => {
        const { accounts: chart, fiscalYearStartMonth } = await setup(tx, businessId);
        const dates = compareTo ? [asOf, compareTo] : [asOf];
        const columns: StatementColumn[] = dates.map((d, i) => ({
          key: i === 0 ? 'current' : 'compare',
          label: dayLabel(d),
          from: null,
          to: d,
          locationId: null,
        }));
        const data = [];
        for (const d of dates) {
          data.push({
            closing: await movements(tx, businessId, { from: null, to: d }),
            beforeYear: await movements(tx, businessId, {
              from: null,
              to: dayBefore(fiscalYearStart(d, fiscalYearStartMonth)),
            }),
          });
        }
        const bs = balanceSheet(chart, data);
        return {
          businessId,
          asOf,
          fiscalYearStartMonth,
          columns,
          sections: bs.sections.map((s) => ({
            ...s,
            rows: s.rows.map((r) => ({
              ...r,
              accountIds: [...r.accountIds],
              amountsMinor: [...r.amountsMinor],
            })),
            totalMinor: [...s.totalMinor],
          })),
          totalAssetsMinor: [...bs.totalAssetsMinor],
          totalLiabilitiesMinor: [...bs.totalLiabilitiesMinor],
          totalEquityMinor: [...bs.totalEquityMinor],
          liabilitiesAndEquityMinor: [...bs.liabilitiesAndEquityMinor],
          balanced: [...bs.balanced],
        };
      });
    },
  );
};
