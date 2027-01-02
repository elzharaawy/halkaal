import { schema } from '@tably/db/pg';
import {
  cashFlowEntriesQuerySchema,
  cashFlowEntriesSchema,
  cashFlowQuerySchema,
  cashFlowSchema,
  errorResponseSchema,
  journalRef,
  TRANSFER_TYPES,
  transferBalancesQuerySchema,
  transferBalancesSchema,
  transferInputSchema,
  transferSchema,
  uuidSchema,
  type Transfer,
  type TransferBalances,
  type TransferInput,
  type TransferType,
} from '@tably/domain';
import {
  canTransfer,
  LedgerError,
  lineEffect,
  manualEntry,
  manualTotal,
  transferLines,
  type ManualLine,
} from '@tably/ledger';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertBusinessExists, assertBusinessWide, conflict, isUniqueViolation } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { AppError } from '../errors';
import { loadBusiness, nameOf, placeIn } from '../finance/bank';
import { loadCashFlow, loadCashFlowEntries } from '../finance/cash-flow';
import { movements } from '../finance/statements';
import type { LedgerService } from '../ledger/ledger-service';
import { lockedThrough } from '../ledger/periods';

const { accounts, journalEntries, manualEntryRequests } = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const businessParam = z.object({ businessId: uuidSchema });

type Account = typeof accounts.$inferSelect;
type TransferRow = typeof manualEntryRequests.$inferSelect;

const taken = () =>
  conflict('This form was already used for another transfer. Open it again.', 'TRANSFER_EXISTS');

/**
 * The cash flow statement and balance transfers (docs/phase-9-plan.md §5), business-wide, each with its own permission. The
 * statement only reads the journal. A transfer is a manual entry with a form in front of it: it is kept as a request like
 * the others, and changed or deleted like them.
 */
export const cashFlowRoutes: FastifyPluginAsyncZod<{ db: Db; ledger: LedgerService }> = async (
  app,
  { db, ledger },
) => {
  const see = app.requirePermission('finance:cash_flow');
  const transfer = app.requirePermission('finance:transfer');

  app.get(
    '/businesses/:businessId/cash-flow',
    {
      preHandler: see,
      schema: {
        tags: ['finance'],
        summary: 'Cash flow statement of a span, for the whole business or one location',
        security: bearer,
        params: businessParam,
        querystring: cashFlowQuerySchema,
        response: { 200: cashFlowSchema, ...errors },
      },
    },
    async (req) => {
      const { businessId } = req.params;
      assertBusinessWide(req.user, businessId);
      return withTenant(db, req.user.org, async (tx) => {
        await assertBusinessExists(tx, businessId);
        return loadCashFlow(tx, businessId, req.query);
      });
    },
  );

  app.get(
    '/businesses/:businessId/cash-flow/entries',
    {
      preHandler: see,
      schema: {
        tags: ['finance'],
        summary: 'The journal entries behind one line of the cash flow statement',
        security: bearer,
        params: businessParam,
        querystring: cashFlowEntriesQuerySchema,
        response: { 200: cashFlowEntriesSchema, ...errors },
      },
    },
    async (req) => {
      const { businessId } = req.params;
      assertBusinessWide(req.user, businessId);
      return withTenant(db, req.user.org, async (tx) => {
        await assertBusinessExists(tx, businessId);
        return loadCashFlowEntries(tx, businessId, req.query);
      });
    },
  );

  // ─── balance transfers ───────────────────────────────────────────────────────

  /** What accounts hold at the end of a day, each on its normal side. */
  async function heldOn(tx: Tx, businessId: string, day: string, locationId: string | null) {
    const rows = await movements(tx, businessId, {
      from: null,
      to: day,
      ...(locationId ? { locationId } : {}),
    });
    const byId = new Map(rows.map((r) => [r.accountId, r]));
    return (a: Pick<Account, 'id' | 'type'>) =>
      lineEffect(a.type, byId.get(a.id) ?? { debitMinor: 0, creditMinor: 0 });
  }

  app.get(
    '/businesses/:businessId/transfer-balances',
    {
      preHandler: transfer,
      schema: {
        tags: ['finance'],
        summary: 'The accounts a transfer may move, with what each holds on a day',
        security: bearer,
        params: businessParam,
        querystring: transferBalancesQuerySchema,
        response: { 200: transferBalancesSchema, ...errors },
      },
    },
    async (req): Promise<TransferBalances> =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const business = await loadBusiness(tx, req.user, businessId);
        const locationId = req.query.locationId ?? null;
        const today = locationId ? placeIn(business, locationId).today : business.today;
        const asOf = req.query.asOf ?? today;
        if (asOf > today) throw new AppError(400, 'BAD_DATE', 'Choose today or an earlier day');
        const chart = (
          await tx
            .select()
            .from(accounts)
            .where(
              and(eq(accounts.businessId, businessId), inArray(accounts.type, [...TRANSFER_TYPES])),
            )
            .orderBy(asc(accounts.code))
        ).filter(canTransfer);
        const then = await heldOn(tx, businessId, asOf, locationId);
        const now = asOf === today ? then : await heldOn(tx, businessId, today, locationId);
        return {
          businessId,
          asOf,
          today,
          locationId,
          lockedThrough: await lockedThrough(tx, businessId),
          accounts: chart.map((a) => ({
            id: a.id,
            code: a.code,
            name: a.name,
            type: a.type as TransferType,
            balanceMinor: then(a),
            todayMinor: now(a),
          })),
        };
      }),
  );

  /** The transfer this form already made, or null. The same id with anything else in it is refused. */
  async function madeBefore(
    tx: Tx,
    businessId: string,
    input: TransferInput,
  ): Promise<Transfer | null> {
    const [row] = await tx
      .select()
      .from(manualEntryRequests)
      .where(eq(manualEntryRequests.id, input.id));
    if (!row) return null;
    const lines = row.lines;
    const text = (l: { accountId: string; amount: number }) => `${l.accountId} ${l.amount}`;
    const kept = lines
      .slice(0, -1)
      .map((l) => text({ accountId: l.accountId, amount: l.debitMinor + l.creditMinor }));
    const sent = input.from.map((l) => text({ accountId: l.accountId, amount: l.amountMinor }));
    const same =
      row.form === 'transfer' &&
      row.businessId === businessId &&
      row.entryDate === input.entryDate &&
      row.locationId === input.locationId &&
      row.note === input.reason &&
      lines.at(-1)?.accountId === input.to.accountId &&
      kept.sort().join() === sent.sort().join();
    if (!same || !row.entryId) throw taken();
    return answer(tx, row.id, row.entryId);
  }

  /**
   * The accounts, held until the transfer is in the books: whoever posts to them waits, so what was seen is what moves.
   * It gives up well before Postgres looks for a deadlock (1 s), so a sale posting at the same moment is never the one refused.
   */
  async function holdAccounts(tx: Tx, businessId: string, ids: string[]): Promise<Account[]> {
    await tx.execute(sql`set local lock_timeout = '400ms'`);
    try {
      const rows = await tx
        .select()
        .from(accounts)
        .where(and(eq(accounts.businessId, businessId), inArray(accounts.id, ids)))
        .orderBy(asc(accounts.id))
        .for('update');
      await tx.execute(sql`set local lock_timeout to default`);
      return rows;
    } catch (error) {
      if ((error as { cause?: { code?: string } }).cause?.code === '55P03')
        throw conflict('Something is still posting. Try again in a moment.', 'BOOKS_BUSY');
      throw error;
    }
  }

  /** The entry's number is given at commit: until then the reference is not known. */
  async function answer(tx: Tx, id: string, entryId: string): Promise<Transfer> {
    const [entry] = await tx
      .select({ no: journalEntries.entryNo })
      .from(journalEntries)
      .where(eq(journalEntries.id, entryId));
    return { id, entryId, ref: journalRef(entry?.no ?? 0) };
  }

  app.post(
    '/businesses/:businessId/transfers',
    {
      preHandler: transfer,
      schema: {
        tags: ['finance'],
        summary: 'Move what accounts hold to another of the same type: posts one manual entry',
        security: bearer,
        params: businessParam,
        body: transferInputSchema,
        response: { 200: transferSchema, 201: transferSchema, ...errors },
      },
    },
    async (req, reply) => {
      const c = req.user;
      const { businessId } = req.params;
      const input = req.body;
      const run = async (tx: Tx) => {
        const business = await loadBusiness(tx, c, businessId);
        // The same form sent twice at once: the second waits here, then finds what the first one posted.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.id}, 0))`);
        const before = await madeBefore(tx, businessId, input);
        if (before) return { made: before, again: true };

        const today = input.locationId ? placeIn(business, input.locationId).today : business.today;
        if (input.entryDate > today)
          throw new AppError(400, 'BAD_DATE', 'Choose today or an earlier day');

        const ids = [...input.from.map((l) => l.accountId), input.to.accountId];
        if (new Set(ids).size !== ids.length)
          throw new AppError(400, 'SAME_ACCOUNT', 'Choose each account once');
        const rows = await holdAccounts(tx, businessId, ids);
        const byId = new Map(rows.map((a) => [a.id, a]));
        const chosen = ids.map((id) => {
          const a = byId.get(id);
          if (!a) throw new AppError(400, 'UNKNOWN_ACCOUNT', 'Choose accounts of this business');
          if (!canTransfer(a))
            throw new AppError(
              400,
              'NOT_TRANSFERABLE',
              `${a.code} ${a.name} cannot be part of a transfer`,
            );
          return a;
        });
        const to = chosen.at(-1)!;
        if (chosen.some((a) => a.type !== to.type))
          throw new AppError(400, 'OTHER_TYPE', 'Move between accounts of the same type');

        const held = await heldOn(tx, businessId, input.entryDate, input.locationId);
        const seen = [...input.from, { ...input.to }];
        if (seen.some((s) => held(byId.get(s.accountId)!) !== s.balanceMinor))
          throw conflict(
            'A balance changed since you opened this page. Look at the new ones and send it again.',
            'BALANCES_CHANGED',
          );

        const name = await nameOf(tx, c.sub);
        const description = `Transfer to ${to.code} ${to.name}: ${input.reason}`;
        let entryId: string;
        let lines: ManualLine[];
        try {
          lines = transferLines(to.type, input.from, to.id);
        } catch (error) {
          if (error instanceof LedgerError) throw new AppError(400, error.code, error.message);
          throw error;
        }
        const total = manualTotal(lines);
        await tx.insert(manualEntryRequests).values({
          id: input.id,
          orgId: c.org,
          businessId,
          locationId: input.locationId,
          kind: 'entry',
          form: 'transfer',
          status: 'draft',
          entryDate: input.entryDate,
          description,
          note: input.reason,
          lines: lines.map((l) => ({ ...l, memo: null })),
          debitMinor: total,
          creditMinor: total,
          requestedByUserId: c.sub,
          requestedByName: name,
        } satisfies Partial<TransferRow> as TransferRow);
        try {
          const entry = await ledger.postInTx(
            tx,
            manualEntry(
              {
                orgId: c.org,
                businessId,
                locationId: input.locationId,
                entryDate: input.entryDate,
                description,
                currency: business.currency,
                requestId: input.id,
                lines,
              },
              await ledger.loadChart(tx, businessId),
            ),
          );
          entryId = entry.id;
        } catch (error) {
          if (error instanceof LedgerError) throw new AppError(409, error.code, error.message);
          throw error;
        }
        const now = new Date();
        await tx
          .update(manualEntryRequests)
          .set({
            status: 'posted',
            submittedAt: now,
            decidedByUserId: c.sub,
            decidedByName: name,
            decidedAt: now,
            entryId,
          })
          .where(eq(manualEntryRequests.id, input.id));
        return { made: { id: input.id, entryId, ref: '' }, again: false };
      };
      try {
        const { made, again } = await withTenant(db, c.org, run);
        if (again) return reply.code(200).send(made);
        const posted = await withTenant(db, c.org, (tx) => answer(tx, made.id, made.entryId));
        return reply.code(201).send(posted);
      } catch (error) {
        // An id of a record this member cannot see.
        if (isUniqueViolation(error)) throw taken();
        throw error;
      }
    },
  );
};
