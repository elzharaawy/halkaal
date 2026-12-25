import { schema } from '@tably/db/pg';
import {
  errorResponseSchema,
  formatMinor,
  journalExportSchema,
  journalRef,
  lockMonthSchema,
  monthDays,
  monthEndSchema,
  monthLabel,
  monthQuerySchema,
  periodLockSchema,
  tradingDay,
  unlockMonthSchema,
  uuidSchema,
  type JournalExport,
  type MonthCheck,
  type MonthEnd,
  type PeriodLock,
} from '@tably/domain';
import { profitAndLoss } from '@tably/ledger';
import { and, asc, count, desc, eq, inArray, lte, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertBusinessWide, conflict } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { notFound } from '../errors';
import { balanceOf, loadBusiness, nameOf, taxReport, type LoadedBusiness } from '../finance/bank';
import { movements, statementAccounts } from '../finance/statements';
import { holdBooksClosed, lockedThrough, newestLock } from '../ledger/periods';
import { latestReconciliation } from '../stock/reconcile-job';

const {
  accountingPeriods,
  accounts,
  journalEntries,
  journalLines,
  locations,
  manualEntryRequests,
  shifts,
  stockCounts,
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

/** Posting transactions are short: waiting longer than this means something is stuck, so the lock gives up. */
const LOCK_WAIT = '5s';

const toLock = (r: typeof accountingPeriods.$inferSelect): PeriodLock => ({
  id: r.id,
  month: r.month,
  lockedByName: r.lockedByName,
  lockedAt: r.lockedAt.toISOString(),
  warnings: r.warnings,
  unlocked: r.unlockedAt
    ? {
        byName: r.unlockedByName ?? '',
        at: r.unlockedAt.toISOString(),
        reason: r.unlockReason ?? '',
      }
    : null,
});

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** Is every location past the month's last trading day? Today's sales must never meet a locked day. */
const isOver = (b: LoadedBusiness, to: string) =>
  b.places.length > 0 ? b.places.every((p) => p.today > to) : b.today > to;

/**
 * Month end (phase 5 slice 8): what is still open in a month, locking and unlocking it, and the accountant's export.
 * Reading needs `finance:view`; locking and unlocking `finance:close`, all business-wide.
 */
export const monthEndRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const view = app.requirePermission('finance:view');
  const close = app.requirePermission('finance:close');

  /** The checklist of the design `month-end`. A warning never stops the lock. */
  async function checksOf(tx: Tx, b: LoadedBusiness, month: string): Promise<MonthCheck[]> {
    const { from, to } = monthDays(month);
    const businessId = b.biz.id;
    const place = new Map(b.places.map((p) => [p.id, p]));
    const dayAt = (locationId: string, at: Date) => {
      const p = place.get(locationId)!;
      return tradingDay(at, p.timezone, p.dayRolloverHour);
    };

    const drawers = await tx
      .select({
        locationId: shifts.locationId,
        status: shifts.status,
        openedAt: shifts.openedAt,
        closedAt: shifts.closedAt,
      })
      .from(shifts)
      .where(
        and(
          eq(shifts.businessId, businessId),
          // Two days wider than the month, then kept by each location's own trading day.
          sql`${shifts.openedAt} < (${to}::date + 2)`,
          sql`(${shifts.closedAt} is null or ${shifts.closedAt} >= (${from}::date - 2))`,
        ),
      );
    const open = drawers.filter(
      (s) => s.status === 'open' && dayAt(s.locationId, s.openedAt) <= to,
    );
    const closed = drawers.filter((s) => {
      const day = s.closedAt ? dayAt(s.locationId, s.closedAt) : null;
      return day !== null && day >= from && day <= to;
    });

    const [sides] = await tx
      .select({
        debit: sql<string>`coalesce(sum(${journalLines.debitMinor}), 0)`,
        credit: sql<string>`coalesce(sum(${journalLines.creditMinor}), 0)`,
      })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
      .where(and(eq(journalEntries.businessId, businessId), lte(journalEntries.entryDate, to)));
    const balanced = Number(sides?.debit) === Number(sides?.credit);

    const checks: MonthCheck[] = [
      {
        key: 'drawers',
        ok: open.length === 0,
        text: open.length
          ? `${plural(open.length, 'drawer')} from the month still open`
          : `Every drawer is closed (${plural(closed.length, 'shift')})`,
      },
      {
        key: 'trial-balance',
        ok: balanced,
        text: balanced ? 'Trial balance is balanced' : 'Trial balance does not balance',
      },
    ];

    // Stock: only for locations that keep it (their first count is posted).
    const counts = await tx
      .select({
        locationId: stockCounts.locationId,
        kind: stockCounts.kind,
        entryDate: stockCounts.entryDate,
      })
      .from(stockCounts)
      .where(and(eq(stockCounts.businessId, businessId), eq(stockCounts.status, 'posted')));
    const live = new Set(
      counts
        .filter((c) => c.kind === 'first' && c.entryDate !== null && c.entryDate <= to)
        .map((c) => c.locationId),
    );
    if (live.size > 0) {
      const last = await latestReconciliation(tx, businessId);
      const minutes = last
        ? Math.max(0, Math.round((Date.now() - Date.parse(last.checkedAt)) / 60_000))
        : 0;
      const ago =
        minutes < 120
          ? `${minutes} min ago`
          : minutes < 2_880
            ? `${Math.round(minutes / 60)} hours ago`
            : `${Math.round(minutes / 1_440)} days ago`;
      checks.push({
        key: 'stock',
        ok: last?.ok ?? false,
        text: !last
          ? 'Stock has not been checked against the books yet'
          : last.ok
            ? `Stock matches the books (checked ${ago})`
            : `Stock differs from the books (checked ${ago})`,
      });
      const counted = new Map<string, string>();
      for (const c of counts)
        if (c.entryDate && c.entryDate >= from && c.entryDate <= to)
          if ((counted.get(c.locationId) ?? '') < c.entryDate)
            counted.set(c.locationId, c.entryDate);
      const missing = [...live].filter((id) => !counted.has(id));
      checks.push({
        key: 'count',
        ok: missing.length === 0,
        text: missing.length
          ? `No stock count this month at ${missing.map((id) => place.get(id)?.name ?? '').join(', ')}`
          : `Stock counted, last on ${[...counted.values()].sort().at(-1)}`,
      });
    }

    const cash = await balanceOf(tx, businessId, '1020', undefined, to);
    const card = await balanceOf(tx, businessId, '1010', undefined, to);
    const tax = await taxReport(tx, b, month);
    const [waiting] = await tx
      .select({ n: count() })
      .from(manualEntryRequests)
      .where(
        and(
          eq(manualEntryRequests.businessId, businessId),
          inArray(manualEntryRequests.status, ['draft', 'pending']),
          lte(manualEntryRequests.entryDate, to),
        ),
      );
    const name = monthLabel(month).split(' ')[0]!;
    checks.push(
      {
        key: 'cash',
        ok: cash === 0,
        text:
          cash === 0
            ? `Cash deposited: cash in transit is ${formatMinor(0)}`
            : cash > 0
              ? `Cash not deposited: ${formatMinor(cash)} in cash in transit`
              : `Cash in transit is below zero (${formatMinor(cash)}): more was taken out than was waiting`,
      },
      {
        key: 'card',
        ok: card === 0,
        text:
          card === 0
            ? 'Card payouts recorded: card clearing is empty'
            : `Card payouts not recorded: ${formatMinor(card)} in card clearing`,
      },
      {
        key: 'tax',
        ok: tax.dueMinor === 0,
        text:
          tax.dueMinor === 0
            ? tax.netTaxMinor === 0
              ? `No sales tax due for ${name}`
              : `Sales tax for ${name} is paid`
            : `Sales tax for ${name} not paid yet (${formatMinor(tax.dueMinor)})`,
      },
    );
    const n = waiting?.n ?? 0;
    if (n > 0)
      checks.push({
        key: 'manual',
        ok: false,
        text: `${plural(n, 'manual entry').replace('entrys', 'entries')} not posted yet, dated on or before ${to}`,
      });
    return checks;
  }

  async function monthEnd(tx: Tx, b: LoadedBusiness, month: string): Promise<MonthEnd> {
    const { from, to } = monthDays(month);
    const businessId = b.biz.id;
    const newest = await newestLock(tx, businessId);
    const through = newest ? monthDays(newest.month).to : null;
    const locks = await tx
      .select()
      .from(accountingPeriods)
      .where(and(eq(accountingPeriods.businessId, businessId), eq(accountingPeriods.month, month)))
      .orderBy(desc(accountingPeriods.lockedAt));
    const standing = locks.find((l) => !l.unlockedAt) ?? null;
    const [entries] = await tx
      .select({ n: count() })
      .from(journalEntries)
      .where(
        and(
          eq(journalEntries.businessId, businessId),
          sql`${journalEntries.entryDate} between ${from} and ${to}`,
        ),
      );
    // Late ones both of this month (posted later) and posted in it (from before).
    const late = await tx
      .select({
        id: journalEntries.id,
        entryNo: journalEntries.entryNo,
        description: journalEntries.description,
        sourceType: journalEntries.sourceType,
        locationName: locations.name,
        lateOf: journalEntries.lateOf,
        entryDate: journalEntries.entryDate,
        revenue: sql<string>`coalesce(sum(case when ${accounts.type} = 'revenue' then ${journalLines.creditMinor} - ${journalLines.debitMinor} end), 0)`,
        total: sql<string>`coalesce(sum(${journalLines.debitMinor}), 0)`,
      })
      .from(journalEntries)
      .innerJoin(journalLines, eq(journalLines.entryId, journalEntries.id))
      .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
      .leftJoin(locations, eq(locations.id, journalEntries.locationId))
      .where(
        and(
          eq(journalEntries.businessId, businessId),
          sql`${journalEntries.lateOf} is not null`,
          sql`(${journalEntries.lateOf} between ${from} and ${to} or ${journalEntries.entryDate} between ${from} and ${to})`,
        ),
      )
      .groupBy(journalEntries.id, locations.name)
      .orderBy(asc(journalEntries.entryNo))
      .limit(500);
    const pnl = profitAndLoss(await statementAccounts(tx, businessId), [
      await movements(tx, businessId, { from, to }),
    ]);
    return {
      businessId,
      month,
      from,
      to,
      lockedThrough: through,
      locked: through !== null && through >= to,
      lock: standing ? toLock(standing) : null,
      canUnlock: standing !== null && standing.id === newest?.id,
      over: isOver(b, to),
      checks: await checksOf(tx, b, month),
      late: late.map((e) => ({
        entryId: e.id,
        ref: journalRef(e.entryNo ?? 0),
        description: e.description,
        locationName: e.locationName,
        belongsTo: e.lateOf!,
        postedOn: e.entryDate,
        amountMinor: Number(
          e.sourceType === 'order' || e.sourceType === 'refund' ? e.revenue : e.total,
        ),
      })),
      netSalesMinor: pnl.revenueMinor[0]!,
      grossProfitMinor: pnl.grossProfitMinor[0]!,
      netProfitMinor: pnl.netProfitMinor[0]!,
      entries: entries?.n ?? 0,
      fiscalYearStartMonth: b.biz.fiscalYearStartMonth,
      history: locks.map(toLock),
    };
  }

  app.get(
    '/businesses/:businessId/month-end',
    {
      preHandler: view,
      schema: {
        tags: ['finance'],
        summary: 'Month end: what to check before locking, late entries, the month in short, locks',
        security: bearer,
        params: businessParam,
        querystring: monthQuerySchema,
        response: { 200: monthEndSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) =>
        monthEnd(tx, await loadBusiness(tx, req.user, req.params.businessId), req.query.month),
      ),
  );

  /** Holds the books for a lock change; 409 when postings under way do not finish in time. */
  async function closeBooks(tx: Tx, businessId: string) {
    await tx.execute(sql.raw(`set local lock_timeout = '${LOCK_WAIT}'`));
    try {
      await holdBooksClosed(tx, businessId);
    } catch (error) {
      const code = (error as { cause?: { code?: string }; code?: string }).cause?.code;
      if (code === '55P03')
        throw conflict('Something is still posting. Try again in a moment.', 'BOOKS_BUSY');
      throw error;
    }
  }

  app.post(
    '/businesses/:businessId/period-locks',
    {
      preHandler: close,
      schema: {
        tags: ['finance'],
        summary: 'Lock a month: nothing posts on or before its last day any more',
        security: bearer,
        params: businessParam,
        body: lockMonthSchema,
        response: { 201: periodLockSchema, ...errors },
      },
    },
    async (req, reply) => {
      const lock = await withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const { month } = req.body;
        const { to } = monthDays(month);
        const b = await loadBusiness(tx, req.user, businessId);
        if (!isOver(b, to))
          throw conflict(
            `${monthLabel(month)} is not over yet at every location`,
            'MONTH_NOT_OVER',
          );
        await closeBooks(tx, businessId);
        const through = await lockedThrough(tx, businessId);
        if (through && through >= to)
          throw conflict(`${monthLabel(month)} is already locked`, 'ALREADY_LOCKED');
        const warnings = (await checksOf(tx, b, month)).filter((c) => !c.ok).map((c) => c.text);
        const [row] = await tx
          .insert(accountingPeriods)
          .values({
            orgId: req.user.org,
            businessId,
            month,
            lockedByName: await nameOf(tx, req.user.sub),
            warnings,
          })
          .returning();
        return toLock(row!);
      });
      return reply.code(201).send(lock);
    },
  );

  app.post(
    '/period-locks/:id/unlock',
    {
      preHandler: close,
      schema: {
        tags: ['finance'],
        summary: 'Unlock the newest locked month; who and why stay on the lock',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        body: unlockMonthSchema,
        response: { 200: periodLockSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const [found] = await tx
          .select({ businessId: accountingPeriods.businessId })
          .from(accountingPeriods)
          .where(eq(accountingPeriods.id, req.params.id));
        if (!found) throw notFound('Lock not found');
        assertBusinessWide(req.user, found.businessId);
        await closeBooks(tx, found.businessId);
        const newest = await newestLock(tx, found.businessId);
        if (newest?.id !== req.params.id)
          throw conflict('Only the newest locked month can be unlocked', 'NOT_NEWEST');
        const [row] = await tx
          .update(accountingPeriods)
          .set({
            unlockedAt: new Date(),
            unlockedByName: await nameOf(tx, req.user.sub),
            unlockReason: req.body.reason,
          })
          .where(eq(accountingPeriods.id, newest.id))
          .returning();
        return toLock(row!);
      }),
  );

  app.get(
    '/businesses/:businessId/journal-export',
    {
      preHandler: view,
      schema: {
        tags: ['finance'],
        summary: "Every journal line of a month, for the accountant's files",
        security: bearer,
        params: businessParam,
        querystring: monthQuerySchema,
        response: { 200: journalExportSchema, ...errors },
      },
    },
    async (req): Promise<JournalExport> =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const { month } = req.query;
        const { from, to } = monthDays(month);
        const b = await loadBusiness(tx, req.user, businessId);
        const rows = await tx
          .select({
            entryNo: journalEntries.entryNo,
            entryDate: journalEntries.entryDate,
            lateOf: journalEntries.lateOf,
            sourceType: journalEntries.sourceType,
            description: journalEntries.description,
            locationName: locations.name,
            code: accounts.code,
            accountName: accounts.name,
            memo: journalLines.memo,
            debitMinor: journalLines.debitMinor,
            creditMinor: journalLines.creditMinor,
          })
          .from(journalLines)
          .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
          .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
          .leftJoin(locations, eq(locations.id, journalEntries.locationId))
          .where(
            and(
              eq(journalEntries.businessId, businessId),
              sql`${journalEntries.entryDate} between ${from} and ${to}`,
            ),
          )
          .orderBy(asc(journalEntries.entryNo), asc(journalLines.lineNo));
        return {
          businessId,
          month,
          currency: b.currency,
          lines: rows.map(({ entryNo, ...r }) => ({ ...r, ref: journalRef(entryNo ?? 0) })),
        };
      }),
  );
};
