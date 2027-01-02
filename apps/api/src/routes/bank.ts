import { schema } from '@tably/db/pg';
import {
  bankDepositInputSchema,
  bankMatchInputSchema,
  bankMatchSchema,
  bankOverviewSchema,
  cardSettlementInputSchema,
  errorResponseSchema,
  journalRef,
  LEDGER_MAX_ROWS,
  monthDays,
  monthLabel,
  salesTaxQuerySchema,
  salesTaxReportSchema,
  taxPaymentInputSchema,
  tipPayoutInputSchema,
  tipsReportSchema,
  undoInputSchema,
  uuidSchema,
  type BankMatch,
  type BankOverview,
} from '@tably/domain';
import {
  cardSettlementEntry,
  depositEntry,
  openDays,
  salesTaxPaymentEntry,
  tipPayoutEntry,
} from '@tably/ledger';
import { and, asc, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertBusinessWide, conflict } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { payFromDrawer, returnToDrawer } from '../drawer';
import { AppError, notFound } from '../errors';
import {
  balanceOf,
  DEBIT_NET,
  LIST,
  loadBusiness,
  lockBank,
  lockCashInTransit,
  nameOf,
  placeIn,
  placeOf,
  recorded,
  taxReport,
  tipsReport,
} from '../finance/bank';
import { manualSettlements } from '../finance/settlements';
import { assertVenue } from '../head-office';
import type { LedgerService } from '../ledger/ledger-service';

const {
  accounts,
  bankDeposits,
  bankStatementLines,
  bankStatements,
  cardSettlements,
  journalEntries,
  journalLines,
  shifts,
  taxPayments,
  tipPayouts,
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
const locationParam = z.object({ locationId: uuidSchema });
const idParam = z.object({ id: uuidSchema });
const created = z.object({ id: uuidSchema });

const notInFuture = (day: string, today: string) => {
  if (day > today) throw new AppError(400, 'BAD_DATE', 'That day has not come yet');
};
const refuseMoreThan = (amount: number, held: number, message: string) => {
  if (amount > held) throw conflict(message, 'MORE_THAN_HELD');
};

/** Records that can be undone, and the journal source each one posted. */
const UNDO = [
  {
    path: 'card-settlements',
    table: cardSettlements,
    source: 'card_settlement',
    what: 'card payout',
  },
  { path: 'bank-deposits', table: bankDeposits, source: 'bank_deposit', what: 'cash deposit' },
  { path: 'tax-payments', table: taxPayments, source: 'tax_payment', what: 'sales tax payment' },
  { path: 'tip-payouts', table: tipPayouts, source: 'tip_payout', what: 'tip payout' },
] as const;

/**
 * Bank and clearing (phase 5 slice 7): card payouts (1010 to the bank, less fees), cash deposits (1020 to the bank),
 * bank statements matched by hand, sales tax and its payments, tips and their payouts. Reading needs `finance:view`,
 * recording `finance:manage`, all business-wide. A record never changes: undoing it posts the reversal.
 */
export const bankRoutes: FastifyPluginAsyncZod<{ db: Db; ledger: LedgerService }> = async (
  app,
  { db, ledger },
) => {
  const view = app.requirePermission('finance:view');
  const manage = app.requirePermission('finance:manage');

  // ─── Bank & payouts ──────────────────────────────────────────────────────────

  /** Shifts a deposit that still stands already took. */
  async function depositedShifts(tx: Tx, businessId: string) {
    const rows = await tx
      .select({ ids: bankDeposits.shiftIds })
      .from(bankDeposits)
      .where(and(eq(bankDeposits.businessId, businessId), isNull(bankDeposits.undoneAt)));
    return new Set(rows.flatMap((r) => r.ids));
  }

  app.get(
    '/businesses/:businessId/bank',
    {
      preHandler: view,
      schema: {
        tags: ['finance'],
        summary: 'Card sales not paid out and cash not deposited per location, payouts, deposits',
        security: bearer,
        params: businessParam,
        response: { 200: bankOverviewSchema, ...errors },
      },
    },
    async (req): Promise<BankOverview> =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const b = await loadBusiness(tx, req.user, businessId);
        const isSettlement = sql<boolean>`coalesce(${journalEntries.sourceType} = 'card_settlement', false)`;
        const clearing = await tx
          .select({
            locationId: journalEntries.locationId,
            code: accounts.code,
            day: journalEntries.entryDate,
            settlement: isSettlement,
            net: DEBIT_NET,
          })
          .from(journalLines)
          .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
          .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
          .where(
            and(
              eq(journalEntries.businessId, businessId),
              inArray(accounts.code, ['1010', '1020']),
            ),
          )
          .groupBy(
            journalEntries.locationId,
            accounts.code,
            journalEntries.entryDate,
            isSettlement,
          );
        const closed = await tx
          .select()
          .from(shifts)
          .where(
            and(
              eq(shifts.businessId, businessId),
              eq(shifts.status, 'closed'),
              gt(shifts.countedMinor, shifts.openingFloatMinor),
            ),
          )
          .orderBy(asc(shifts.closedAt));
        const done = await depositedShifts(tx, businessId);
        const month = monthDays(b.today.slice(0, 7));
        const [fees] = await tx
          .select({ net: DEBIT_NET })
          .from(journalLines)
          .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
          .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
          .where(
            and(
              eq(journalEntries.businessId, businessId),
              eq(accounts.code, '6400'),
              sql`${journalEntries.entryDate} between ${month.from} and ${month.to}`,
            ),
          );
        const [covered] = await tx
          .select({ gross: sql<string>`coalesce(sum(${cardSettlements.grossMinor}), 0)` })
          .from(cardSettlements)
          .where(
            and(
              eq(cardSettlements.businessId, businessId),
              isNull(cardSettlements.undoneAt),
              sql`${cardSettlements.entryDate} between ${month.from} and ${month.to}`,
            ),
          );
        const settlements = await tx
          .select()
          .from(cardSettlements)
          .where(eq(cardSettlements.businessId, businessId))
          .orderBy(desc(cardSettlements.entryDate), desc(cardSettlements.createdAt))
          .limit(LIST);
        const deposits = await tx
          .select()
          .from(bankDeposits)
          .where(eq(bankDeposits.businessId, businessId))
          .orderBy(desc(bankDeposits.entryDate), desc(bankDeposits.createdAt))
          .limit(LIST);
        const placeName = new Map(b.places.map((p) => [p.id, p.name]));
        return {
          businessId,
          locations: b.places
            .filter((p) => p.kind === 'venue')
            .map((p) => {
              const own = clearing.filter((r) => r.locationId === p.id);
              const sum = (rows: typeof own) => rows.reduce((s, r) => s + Number(r.net), 0);
              const card = own.filter((r) => r.code === '1010');
              const settled = -sum(card.filter((r) => r.settlement));
              return {
                id: p.id,
                name: p.name,
                today: p.today,
                cardMinor: sum(card),
                cardDays: openDays(
                  card
                    .filter((r) => !r.settlement)
                    .map((r) => ({ day: r.day, amountMinor: Number(r.net) })),
                  settled === 0 ? 0 : settled,
                ),
                // Below zero while a drawer holds change from the safe: nothing is waiting then.
                cashMinor: Math.max(0, sum(own.filter((r) => r.code === '1020'))),
                drawers: closed
                  .filter((s) => s.locationId === p.id && !done.has(s.id))
                  .map((s) => ({
                    id: s.id,
                    name: s.drawerName,
                    closedAt: s.closedAt!.toISOString(),
                    takingsMinor: s.countedMinor! - s.openingFloatMinor,
                  })),
              };
            }),
          feesMinor: Number(fees?.net ?? 0),
          feesOnMinor: Number(covered?.gross ?? 0),
          settlements: settlements.map((s) => ({
            ...recorded(s),
            locationId: s.locationId,
            locationName: placeName.get(s.locationId) ?? '',
            from: s.coversFrom,
            to: s.coversTo,
            grossMinor: s.grossMinor,
            feesMinor: s.feesMinor,
            netMinor: s.grossMinor - s.feesMinor,
          })),
          deposits: deposits.map((d) => ({
            ...recorded(d),
            locationId: d.locationId,
            locationName: placeName.get(d.locationId) ?? '',
            amountMinor: d.amountMinor,
            shifts: d.shiftIds.length,
          })),
        };
      }),
  );

  app.post(
    '/businesses/:businessId/card-settlements',
    {
      preHandler: manage,
      schema: {
        tags: ['finance'],
        summary: "Record a processor's payout of card sales (Dr bank and card fees, Cr clearing)",
        security: bearer,
        params: businessParam,
        body: cardSettlementInputSchema,
        response: { 201: created, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const b = await loadBusiness(tx, req.user, businessId);
        await lockBank(tx, businessId);
        const byName = await nameOf(tx, req.user.sub);
        const account = await ledger.accountsByCode(tx, businessId);
        let first: { id: string } | undefined;
        for (const s of manualSettlements.read(req.body)) {
          const place = placeIn(b, s.locationId);
          await assertVenue(tx, place.id);
          notInFuture(s.paidOn, place.today);
          refuseMoreThan(
            s.grossMinor,
            await balanceOf(tx, businessId, '1010', place.id),
            `That is more than the card sales waiting to be paid out at ${place.name}`,
          );
          const [row] = await tx
            .insert(cardSettlements)
            .values({
              orgId: req.user.org,
              businessId,
              locationId: place.id,
              entryDate: s.paidOn,
              reference: s.reference,
              byName,
              source: s.source,
              coversFrom: s.from,
              coversTo: s.to,
              grossMinor: s.grossMinor,
              feesMinor: s.feesMinor,
            })
            .returning({ id: cardSettlements.id });
          first ??= row;
          await ledger.postInTx(
            tx,
            cardSettlementEntry({
              orgId: req.user.org,
              businessId,
              locationId: place.id,
              entryDate: s.paidOn,
              currency: b.currency,
              settlementId: row!.id,
              grossMinor: s.grossMinor,
              feesMinor: s.feesMinor,
              reference: s.reference,
              bankAccountId: account('1100'),
              feesAccountId: account('6400'),
              clearingAccountId: account('1010'),
            }),
          );
        }
        return first!;
      });
      return reply.code(201).send(out);
    },
  );

  app.post(
    '/businesses/:businessId/bank-deposits',
    {
      preHandler: manage,
      schema: {
        tags: ['finance'],
        summary: 'Record cash taken to the bank, and the closed drawers it came from',
        security: bearer,
        params: businessParam,
        body: bankDepositInputSchema,
        response: { 201: created, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const { amountMinor, paidOn } = req.body;
        const b = await loadBusiness(tx, req.user, businessId);
        const place = placeIn(b, req.body.locationId);
        await assertVenue(tx, place.id);
        notInFuture(paidOn, place.today);
        await lockBank(tx, businessId);
        const shiftIds = [...new Set(req.body.shiftIds)];
        if (shiftIds.length) {
          const rows = await tx
            .select({ id: shifts.id, status: shifts.status })
            .from(shifts)
            .where(and(inArray(shifts.id, shiftIds), eq(shifts.locationId, place.id)));
          if (rows.length !== shiftIds.length) throw notFound('Drawer not found');
          if (rows.some((r) => r.status !== 'closed'))
            throw conflict('Close the drawer before depositing its cash', 'NOT_CLOSED');
          const done = await depositedShifts(tx, businessId);
          if (shiftIds.some((id) => done.has(id)))
            throw conflict('One of these drawers is already deposited', 'ALREADY_DEPOSITED');
        }
        await lockCashInTransit(tx, place.id);
        refuseMoreThan(
          amountMinor,
          await balanceOf(tx, businessId, '1020', place.id),
          `That is more than the cash waiting to be deposited at ${place.name}`,
        );
        const slipNumber = req.body.reference || null;
        const [row] = await tx
          .insert(bankDeposits)
          .values({
            orgId: req.user.org,
            businessId,
            locationId: place.id,
            entryDate: paidOn,
            reference: slipNumber,
            byName: await nameOf(tx, req.user.sub),
            amountMinor,
            shiftIds,
          })
          .returning({ id: bankDeposits.id });
        const account = await ledger.accountsByCode(tx, businessId);
        await ledger.postInTx(
          tx,
          depositEntry({
            orgId: req.user.org,
            businessId,
            locationId: place.id,
            entryDate: paidOn,
            currency: b.currency,
            depositId: row!.id,
            amountMinor,
            slipNumber,
            bankAccountId: account('1100'),
            transitAccountId: account('1020'),
          }),
        );
        return row!;
      });
      return reply.code(201).send(out);
    },
  );

  // ─── Undo ────────────────────────────────────────────────────────────────────

  for (const u of UNDO)
    app.post(
      `/${u.path}/:id/undo`,
      {
        preHandler: manage,
        schema: {
          tags: ['finance'],
          summary: `Undo a ${u.what} recorded by mistake: its entry is reversed today, the record says who and why`,
          security: bearer,
          params: idParam,
          body: undoInputSchema,
          response: { 200: created, ...errors },
        },
      },
      async (req) =>
        withTenant(db, req.user.org, async (tx) => {
          const read = async () => {
            const [row] = await tx.select().from(u.table).where(eq(u.table.id, req.params.id));
            if (!row) throw notFound('Record not found');
            return row;
          };
          const { businessId } = await read();
          const b = await loadBusiness(tx, req.user, businessId);
          await lockBank(tx, businessId);
          const row = await read();
          if (row.undoneAt) throw conflict('This is already undone', 'ALREADY_UNDONE');
          if ('payRunId' in row && row.payRunId)
            throw conflict(
              'Tips paid through payroll are part of the pay run, which is in the books',
              'PAID_THROUGH_PAYROLL',
            );
          const byName = await nameOf(tx, req.user.sub);
          const { reason } = req.body;
          if ('cashMovementId' in row && row.cashMovementId)
            await returnToDrawer(tx, row.cashMovementId, {
              orgId: row.orgId,
              locationId: row.locationId,
              amountMinor: row.amountMinor,
              reason: `Tips not paid: ${row.staffName}`,
              byName,
            });
          const today = 'locationId' in row ? placeIn(b, row.locationId).today : b.today;
          await ledger.reverseSource(
            tx,
            businessId,
            { type: u.source, id: row.id },
            // Never before the entry it reverses.
            today > row.entryDate ? today : row.entryDate,
            `Undone ${u.what}: ${reason}`,
          );
          await tx
            .update(u.table)
            .set({ undoneAt: new Date(), undoneByName: byName, undoneReason: reason })
            .where(eq(u.table.id, row.id));
          return { id: row.id };
        }),
    );

  // ─── Matching the bank statement ─────────────────────────────────────────────

  async function newestStatement(tx: Tx, businessId: string) {
    const [last] = await tx
      .select()
      .from(bankStatements)
      .where(eq(bankStatements.businessId, businessId))
      .orderBy(desc(bankStatements.statementDate))
      .limit(1);
    return last ?? null;
  }

  const unmatched = (businessId: string) =>
    and(
      eq(journalEntries.businessId, businessId),
      eq(accounts.code, '1100'),
      isNull(bankStatementLines.lineId),
    );

  app.get(
    '/businesses/:businessId/bank-match',
    {
      preHandler: view,
      schema: {
        tags: ['finance'],
        summary: 'Bank lines (1100) not on a matched statement yet, and the matched statements',
        security: bearer,
        params: businessParam,
        response: { 200: bankMatchSchema, ...errors },
      },
    },
    async (req): Promise<BankMatch> =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const b = await loadBusiness(tx, req.user, businessId);
        const lines = await tx
          .select({
            id: journalLines.id,
            entryId: journalEntries.id,
            entryNo: journalEntries.entryNo,
            entryDate: journalEntries.entryDate,
            sourceType: journalEntries.sourceType,
            description: journalEntries.description,
            debitMinor: journalLines.debitMinor,
            creditMinor: journalLines.creditMinor,
            total: sql<string>`count(*) over ()`,
          })
          .from(journalLines)
          .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
          .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
          .leftJoin(bankStatementLines, eq(bankStatementLines.lineId, journalLines.id))
          .where(unmatched(businessId))
          .orderBy(asc(journalEntries.entryDate), asc(journalEntries.entryNo))
          .limit(LEDGER_MAX_ROWS);
        const statements = await tx
          .select({
            id: bankStatements.id,
            statementDate: bankStatements.statementDate,
            balanceMinor: bankStatements.balanceMinor,
            byName: bankStatements.byName,
            createdAt: bankStatements.createdAt,
            lines: sql<number>`count(${bankStatementLines.lineId})::int`,
          })
          .from(bankStatements)
          .leftJoin(bankStatementLines, eq(bankStatementLines.statementId, bankStatements.id))
          .where(eq(bankStatements.businessId, businessId))
          .groupBy(bankStatements.id)
          .orderBy(desc(bankStatements.statementDate))
          .limit(LIST);
        return {
          businessId,
          today: b.today,
          matchedMinor: statements[0]?.balanceMinor ?? 0,
          bookMinor: await balanceOf(tx, businessId, '1100'),
          lines: lines.map((l) => ({
            id: l.id,
            entryId: l.entryId,
            ref: journalRef(l.entryNo ?? 0),
            entryDate: l.entryDate,
            sourceType: l.sourceType,
            description: l.description,
            amountMinor: l.debitMinor - l.creditMinor,
          })),
          omitted: Number(lines[0]?.total ?? 0) - lines.length,
          statements: statements.map(({ createdAt, ...s }) => ({
            ...s,
            at: createdAt.toISOString(),
          })),
        };
      }),
  );

  app.post(
    '/businesses/:businessId/bank-statements',
    {
      preHandler: manage,
      schema: {
        tags: ['finance'],
        summary:
          "Match a bank statement: the last matched balance plus the lines ticked must equal the statement's closing balance",
        security: bearer,
        params: businessParam,
        body: bankMatchInputSchema,
        response: { 201: created, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const { statementDate, balanceMinor } = req.body;
        const b = await loadBusiness(tx, req.user, businessId);
        notInFuture(statementDate, b.today);
        await lockBank(tx, businessId);
        const last = await newestStatement(tx, businessId);
        if (last && statementDate <= last.statementDate)
          throw new AppError(
            400,
            'BAD_DATE',
            `The statement of ${last.statementDate} is already matched: use a later day`,
          );
        const ids = [...new Set(req.body.lineIds)];
        const lines = ids.length
          ? await tx
              .select({
                id: journalLines.id,
                day: journalEntries.entryDate,
                debitMinor: journalLines.debitMinor,
                creditMinor: journalLines.creditMinor,
              })
              .from(journalLines)
              .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
              .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
              .leftJoin(bankStatementLines, eq(bankStatementLines.lineId, journalLines.id))
              .where(and(unmatched(businessId), inArray(journalLines.id, ids)))
          : [];
        if (lines.length !== ids.length)
          throw conflict('Some lines are already matched. Reload the page.', 'LINES_CHANGED');
        if (lines.some((l) => l.day > statementDate))
          throw new AppError(400, 'BAD_DATE', 'A line is dated after the statement');
        const total =
          (last?.balanceMinor ?? 0) + lines.reduce((s, l) => s + l.debitMinor - l.creditMinor, 0);
        if (total !== balanceMinor)
          throw new AppError(
            409,
            'NOT_MATCHED',
            'The lines ticked do not add up to the statement balance',
            { differenceMinor: balanceMinor - total },
          );
        const [row] = await tx
          .insert(bankStatements)
          .values({
            orgId: req.user.org,
            businessId,
            statementDate,
            balanceMinor,
            byName: await nameOf(tx, req.user.sub),
          })
          .returning({ id: bankStatements.id });
        if (lines.length)
          await tx
            .insert(bankStatementLines)
            .values(
              lines.map((l) => ({ lineId: l.id, orgId: req.user.org, statementId: row!.id })),
            );
        return row!;
      });
      return reply.code(201).send(out);
    },
  );

  app.delete(
    '/bank-statements/:id',
    {
      preHandler: manage,
      schema: {
        tags: ['finance'],
        summary: 'Take back the newest matched statement, so its lines can be matched again',
        security: bearer,
        params: idParam,
        response: { 200: created, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const [row] = await tx
          .select()
          .from(bankStatements)
          .where(eq(bankStatements.id, req.params.id));
        if (!row) throw notFound('Statement not found');
        assertBusinessWide(req.user, row.businessId);
        await lockBank(tx, row.businessId);
        if ((await newestStatement(tx, row.businessId))?.id !== row.id)
          throw conflict('Only the newest matched statement can be taken back', 'NOT_NEWEST');
        await tx.delete(bankStatements).where(eq(bankStatements.id, row.id));
        return { id: row.id };
      }),
  );

  // ─── Sales tax ───────────────────────────────────────────────────────────────

  app.get(
    '/businesses/:businessId/sales-tax',
    {
      preHandler: view,
      schema: {
        tags: ['finance'],
        summary: 'Sales tax of a month per rate and location, what is due, and payments recorded',
        security: bearer,
        params: businessParam,
        querystring: salesTaxQuerySchema,
        response: { 200: salesTaxReportSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) =>
        taxReport(tx, await loadBusiness(tx, req.user, req.params.businessId), req.query.month),
      ),
  );

  app.post(
    '/businesses/:businessId/tax-payments',
    {
      preHandler: manage,
      schema: {
        tags: ['finance'],
        summary: "Record a payment of a month's sales tax from the bank",
        security: bearer,
        params: businessParam,
        body: taxPaymentInputSchema,
        response: { 201: created, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const { month, paidOn, amountMinor } = req.body;
        const b = await loadBusiness(tx, req.user, businessId);
        notInFuture(paidOn, b.today);
        await lockBank(tx, businessId);
        const { dueMinor } = await taxReport(tx, b, month);
        refuseMoreThan(amountMinor, dueMinor, `That is more than is due for ${monthLabel(month)}`);
        const [row] = await tx
          .insert(taxPayments)
          .values({
            orgId: req.user.org,
            businessId,
            entryDate: paidOn,
            reference: req.body.reference || null,
            byName: await nameOf(tx, req.user.sub),
            month,
            amountMinor,
          })
          .returning({ id: taxPayments.id });
        const account = await ledger.accountsByCode(tx, businessId);
        await ledger.postInTx(
          tx,
          salesTaxPaymentEntry({
            orgId: req.user.org,
            businessId,
            // One return covers every location.
            locationId: null,
            entryDate: paidOn,
            currency: b.currency,
            paymentId: row!.id,
            amountMinor,
            periodLabel: monthLabel(month),
            taxAccountId: account('2100'),
            bankAccountId: account('1100'),
          }),
        );
        return row!;
      });
      return reply.code(201).send(out);
    },
  );

  // ─── Tips ────────────────────────────────────────────────────────────────────

  app.get(
    '/locations/:locationId/tips',
    {
      preHandler: view,
      schema: {
        tags: ['finance'],
        summary: 'Tips held at a location: earned, paid out and owed per person',
        security: bearer,
        params: locationParam,
        response: { 200: tipsReportSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { business, place } = await placeOf(tx, req.user, req.params.locationId);
        return tipsReport(tx, business, place.id);
      }),
  );

  app.post(
    '/locations/:locationId/tip-payouts',
    {
      preHandler: manage,
      schema: {
        tags: ['finance'],
        summary: 'Pay a person the tips they are owed, from the open drawer or the bank',
        security: bearer,
        params: locationParam,
        body: tipPayoutInputSchema,
        response: { 201: created, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        const { business: b, place } = await placeOf(tx, req.user, req.params.locationId);
        const { membershipId, amountMinor, method } = req.body;
        await lockBank(tx, b.biz.id);
        const person = (await tipsReport(tx, b, place.id)).staff.find(
          (s) => s.membershipId === membershipId,
        );
        if (!person) throw notFound('This person has no tips here');
        refuseMoreThan(amountMinor, person.owedMinor, `That is more than ${person.name} is owed`);
        const byName = await nameOf(tx, req.user.sub);
        const base = { orgId: req.user.org, locationId: place.id, amountMinor, byName };
        const cashMovementId =
          method === 'cash'
            ? await payFromDrawer(tx, { ...base, reason: `Tips: ${person.name}` })
            : null;
        const [row] = await tx
          .insert(tipPayouts)
          .values({
            ...base,
            businessId: b.biz.id,
            entryDate: place.today,
            membershipId,
            staffName: person.name,
            method,
            cashMovementId,
          })
          .returning({ id: tipPayouts.id });
        const account = await ledger.accountsByCode(tx, b.biz.id);
        await ledger.postInTx(
          tx,
          tipPayoutEntry({
            orgId: req.user.org,
            businessId: b.biz.id,
            locationId: place.id,
            entryDate: place.today,
            currency: b.currency,
            payoutId: row!.id,
            amountMinor,
            staffName: person.name,
            tipsAccountId: account('2200'),
            paidFromAccountId: account(method === 'cash' ? '1000' : '1100'),
          }),
        );
        return row!;
      });
      return reply.code(201).send(out);
    },
  );
};
