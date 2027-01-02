import { schema } from '@tably/db/pg';
import {
  errorResponseSchema,
  EXPENSE_SOURCES,
  expenseInputSchema,
  expenseListSchema,
  expensesQuerySchema,
  isExpenseAccount,
  journalRef,
  OVER_SHORT_CODE,
  RECEIPT_BODY_LIMIT,
  RECEIPT_MAX_BYTES,
  receiptInputSchema,
  receiptTypeOf,
  undoExpenseSchema,
  uuidSchema,
  type ExpenseInput,
  type ExpenseList,
  type ExpenseRow,
  type ExpenseSource,
} from '@tably/domain';
import { countedDrawerReversal, expenseEntry, LedgerError, reversalOf } from '@tably/ledger';
import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AccessClaims } from '../auth/claims';
import { and2, assertBusinessWide, conflict } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { drawerStillCounting, payFromDrawer, returnToDrawer } from '../drawer';
import { AppError, notFound } from '../errors';
import { loadBusiness, lockBank, nameOf, placeIn, type LoadedBusiness } from '../finance/bank';
import type { LedgerService } from '../ledger/ledger-service';
import { assertNoAssetOn } from '../finance/assets';
import { lockedThrough } from '../ledger/periods';

const { accounts, devices, expenseReceipts, expenses, journalEntries, journalLines, locations } =
  schema;
const { shifts } = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const businessParam = z.object({ businessId: uuidSchema });
const idParam = z.object({ id: uuidSchema });
const created = z.object({ id: uuidSchema });

type Row = typeof expenses.$inferSelect;

/** Every source with a choice of its own; the rest is "other". */
const NAMED = Object.values(EXPENSE_SOURCES).flatMap((s): readonly string[] => s.types);
const fromSource = (source: ExpenseSource) =>
  source === 'other'
    ? or(
        isNull(journalEntries.sourceType),
        sql`${journalEntries.sourceType} not in (${sql.join(
          NAMED.map((t) => sql`${t}`),
          sql`, `,
        )})`,
      )
    : inArray(journalEntries.sourceType, [...EXPENSE_SOURCES[source].types]);

/**
 * Expenses (HQ > Finance > Expenses): every line on the operating and other expense accounts, read from the books so the
 * total is the profit and loss's, and expenses recorded here. A record posts once, never changes, and is undone with
 * the opposite entry. Finance is in every plan, so there is no lock.
 */
export const expenseRoutes: FastifyPluginAsyncZod<{ db: Db; ledger: LedgerService }> = async (
  app,
  { db, ledger },
) => {
  const view = app.requirePermission('finance:view');
  const manage = app.requirePermission('finance:manage');

  /** Whether each location's drawer can pay an expense now. */
  async function placesOf(tx: Tx, b: LoadedBusiness): Promise<ExpenseList['places']> {
    const open = await tx
      .select({ locationId: shifts.locationId, countedAt: shifts.countedAt })
      .from(shifts)
      .where(and(eq(shifts.businessId, b.biz.id), eq(shifts.status, 'open')));
    const relays = await tx
      .select({ locationId: devices.locationId })
      .from(devices)
      .where(
        and(eq(devices.businessId, b.biz.id), eq(devices.kind, 'relay'), isNull(devices.revokedAt)),
      );
    return b.places.map((p) => {
      const shift = open.find((s) => s.locationId === p.id);
      return {
        id: p.id,
        name: p.name,
        today: p.today,
        drawer: relays.some((r) => r.locationId === p.id)
          ? 'relay'
          : !shift
            ? 'closed'
            : shift.countedAt
              ? 'counted'
              : 'open',
      };
    });
  }

  app.get(
    '/businesses/:businessId/expenses',
    {
      preHandler: view,
      schema: {
        tags: ['finance'],
        summary: 'Every expense of a range (operating and other expense accounts), newest first',
        security: bearer,
        params: businessParam,
        querystring: expensesQuerySchema,
        response: { 200: expenseListSchema, ...errors },
      },
    },
    async (req): Promise<ExpenseList> =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const { from, to, locationId, accountId, source, offset, limit } = req.query;
        if (from > to) throw new AppError(400, 'BAD_RANGE', 'The range ends before it starts');
        const b = await loadBusiness(tx, req.user, businessId);
        if (locationId) placeIn(b, locationId);
        const chart = (
          await tx
            .select({
              id: accounts.id,
              code: accounts.code,
              name: accounts.name,
              type: accounts.type,
              isActive: accounts.isActive,
              purpose: accounts.purpose,
            })
            .from(accounts)
            .where(eq(accounts.businessId, businessId))
            .orderBy(asc(accounts.code))
        ).filter(isExpenseAccount);
        const ids = chart.map((a) => a.id);
        if (accountId && !ids.includes(accountId)) throw notFound('Category not found');
        const where = and2(
          eq(journalEntries.businessId, businessId),
          sql`${journalEntries.entryDate} between ${from} and ${to}`,
          inArray(journalLines.accountId, accountId ? [accountId] : ids),
          locationId ? eq(journalEntries.locationId, locationId) : undefined,
          source ? fromSource(source) : undefined,
        );
        const net = sql<string>`sum(${journalLines.debitMinor} - ${journalLines.creditMinor})`;
        const sums = await tx
          .select({ accountId: journalLines.accountId, net, lines: sql<string>`count(*)` })
          .from(journalLines)
          .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
          .where(where)
          .groupBy(journalLines.accountId);
        const rows = await tx
          .select({
            id: journalLines.id,
            entryId: journalEntries.id,
            entryNo: journalEntries.entryNo,
            entryDate: journalEntries.entryDate,
            description: journalEntries.description,
            memo: journalLines.memo,
            accountId: journalLines.accountId,
            locationName: locations.name,
            sourceType: journalEntries.sourceType,
            reversesEntryId: journalEntries.reversesEntryId,
            debitMinor: journalLines.debitMinor,
            creditMinor: journalLines.creditMinor,
            expense: expenses,
            receiptId: expenseReceipts.id,
          })
          .from(journalLines)
          .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
          .leftJoin(locations, eq(locations.id, journalEntries.locationId))
          .leftJoin(
            expenses,
            and(
              eq(journalEntries.sourceType, 'expense'),
              sql`${expenses.id} = case when ${journalEntries.sourceType} = 'expense' then ${journalEntries.sourceId}::uuid end`,
            ),
          )
          .leftJoin(expenseReceipts, eq(expenseReceipts.expenseId, expenses.id))
          .where(where)
          .orderBy(
            desc(journalEntries.entryDate),
            desc(journalEntries.entryNo),
            journalLines.lineNo,
          )
          .limit(limit)
          .offset(offset);
        const nameOfAccount = new Map(chart.map((a) => [a.id, a.name]));
        return {
          businessId,
          from,
          to,
          rows: rows.map((r): ExpenseRow => ({
            id: r.id,
            entryId: r.entryId,
            ref: journalRef(r.entryNo ?? 0),
            entryDate: r.entryDate,
            description: r.memo ? `${r.description} · ${r.memo}` : r.description,
            category: nameOfAccount.get(r.accountId) ?? '',
            locationName: r.locationName,
            sourceType: r.sourceType,
            isReversal: r.reversesEntryId !== null,
            amountMinor: r.debitMinor - r.creditMinor,
            expense: r.expense
              ? {
                  id: r.expense.id,
                  paidFrom: r.expense.paidFrom as 'bank' | 'drawer',
                  byName: r.expense.byName,
                  hasReceipt: r.receiptId !== null,
                  undone: r.expense.undoneAt
                    ? {
                        byName: r.expense.undoneByName ?? '',
                        reason: r.expense.undoneReason ?? '',
                      }
                    : null,
                }
              : null,
          })),
          total: sums.reduce((n, s) => n + Number(s.lines), 0),
          offset,
          limit,
          totalMinor: sums.reduce((n, s) => n + Number(s.net), 0),
          byCategory: sums
            .map((s) => ({
              accountId: s.accountId,
              name: nameOfAccount.get(s.accountId) ?? '',
              amountMinor: Number(s.net),
            }))
            .sort((x, y) => y.amountMinor - x.amountMinor || x.name.localeCompare(y.name)),
          categories: chart.map((a) => ({
            id: a.id,
            code: a.code,
            name: a.name,
            open: a.isActive && !a.purpose && a.code !== OVER_SHORT_CODE,
          })),
          places: await placesOf(tx, b),
          lockedThrough: await lockedThrough(tx, businessId),
        };
      }),
  );

  // ─── The receipt's photo ───────────────────────────────────────────────────

  async function addReceipt(tx: Tx, row: Pick<Row, 'id' | 'orgId' | 'businessId'>, photo: string) {
    const image = Buffer.from(photo, 'base64');
    if (image.length > RECEIPT_MAX_BYTES)
      throw new AppError(400, 'PHOTO_TOO_LARGE', 'The photo is larger than 5 MB');
    const contentType = receiptTypeOf(image);
    if (!contentType)
      throw new AppError(400, 'NOT_A_PHOTO', 'The receipt must be a JPEG, PNG or WebP picture');
    await tx.insert(expenseReceipts).values({
      orgId: row.orgId,
      businessId: row.businessId,
      expenseId: row.id,
      contentType,
      image,
    });
  }

  async function load(tx: Tx, c: AccessClaims, id: string): Promise<Row> {
    const [row] = await tx.select().from(expenses).where(eq(expenses.id, id));
    if (!row) throw notFound('Expense not found');
    assertBusinessWide(c, row.businessId);
    return row;
  }

  app.get(
    '/expenses/:id/receipt',
    {
      preHandler: view,
      schema: {
        tags: ['finance'],
        summary: "The photo of an expense's receipt",
        security: bearer,
        params: idParam,
      },
    },
    async (req, reply) => {
      const receipt = await withTenant(db, req.user.org, async (tx) => {
        const row = await load(tx, req.user, req.params.id);
        const [r] = await tx
          .select({ type: expenseReceipts.contentType, image: expenseReceipts.image })
          .from(expenseReceipts)
          .where(eq(expenseReceipts.expenseId, row.id));
        if (!r) throw notFound('This expense has no receipt photo');
        return r;
      });
      return reply.type(receipt.type).header('content-disposition', 'inline').send(receipt.image);
    },
  );

  app.post(
    '/expenses/:id/receipt',
    {
      preHandler: manage,
      bodyLimit: RECEIPT_BODY_LIMIT,
      schema: {
        tags: ['finance'],
        summary: 'Add the receipt photo to an expense recorded without one (once)',
        security: bearer,
        params: idParam,
        body: receiptInputSchema,
        response: { 201: created, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        const row = await load(tx, req.user, req.params.id);
        await lockBank(tx, row.businessId);
        const [has] = await tx
          .select({ id: expenseReceipts.id })
          .from(expenseReceipts)
          .where(eq(expenseReceipts.expenseId, row.id));
        if (has) throw conflict('This expense already has a receipt photo', 'RECEIPT_EXISTS');
        await addReceipt(tx, row, req.body.photo);
        return { id: row.id };
      });
      return reply.code(201).send(out);
    },
  );

  // ─── Recording and undoing ─────────────────────────────────────────────────

  /** Whether a form sent again is the expense already recorded under its id. */
  const isSame = (row: Row, e: ExpenseInput) =>
    row.locationId === e.locationId &&
    row.entryDate === e.paidOn &&
    row.accountId === e.accountId &&
    row.amountMinor === e.amountMinor &&
    row.paidFrom === e.paidFrom &&
    (row.note ?? '') === (e.note ?? '');

  app.post(
    '/businesses/:businessId/expenses',
    {
      preHandler: manage,
      bodyLimit: RECEIPT_BODY_LIMIT,
      schema: {
        tags: ['finance'],
        summary: 'Record an expense (Dr its account, Cr the bank or the open drawer), once per id',
        security: bearer,
        params: businessParam,
        body: expenseInputSchema,
        response: { 200: created, 201: created, ...errors },
      },
    },
    async (req, reply) => {
      const e = req.body;
      const isNew = await withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const b = await loadBusiness(tx, req.user, businessId);
        const place = placeIn(b, e.locationId);
        // Expenses of a business queue here, so a form sent twice at once finds the first.
        await lockBank(tx, businessId);
        const [before] = await tx.select().from(expenses).where(eq(expenses.id, e.id));
        if (before) {
          if (before.businessId === businessId && isSame(before, e)) return false;
          throw conflict('This form was already used for another expense', 'EXPENSE_EXISTS');
        }
        if (e.paidOn > place.today)
          throw new AppError(400, 'BAD_DATE', 'That day has not come yet');
        const [category] = await tx
          .select()
          .from(accounts)
          .where(and(eq(accounts.id, e.accountId), eq(accounts.businessId, businessId)));
        if (!category) throw notFound('Category not found');
        if (
          !category.isActive ||
          category.purpose ||
          !isExpenseAccount(category) ||
          category.code === OVER_SHORT_CODE
        )
          throw new AppError(400, 'NOT_AN_EXPENSE_ACCOUNT', 'Choose an expense category in use');
        const byName = await nameOf(tx, req.user.sub);
        const what = e.note || category.name;
        let cashMovementId: string | null = null;
        if (e.paidFrom === 'drawer') {
          if (e.paidOn !== place.today)
            throw new AppError(
              400,
              'BAD_DATE',
              'Cash from the open drawer is paid today: choose today, or the bank',
            );
          cashMovementId = await payFromDrawer(tx, {
            orgId: req.user.org,
            locationId: place.id,
            amountMinor: e.amountMinor,
            reason: `Expense: ${what}`,
            byName,
          });
        }
        const [row] = await tx
          .insert(expenses)
          .values({
            id: e.id,
            orgId: req.user.org,
            businessId,
            locationId: place.id,
            entryDate: e.paidOn,
            byName,
            accountId: category.id,
            amountMinor: e.amountMinor,
            paidFrom: e.paidFrom,
            note: e.note || null,
            cashMovementId,
          })
          .returning();
        if (e.photo) await addReceipt(tx, row!, e.photo);
        const account = await ledger.accountsByCode(tx, businessId);
        await ledger.postInTx(
          tx,
          expenseEntry({
            orgId: req.user.org,
            businessId,
            locationId: place.id,
            entryDate: e.paidOn,
            currency: b.currency,
            expenseId: row!.id,
            amountMinor: e.amountMinor,
            description: what,
            expenseAccountId: category.id,
            paidFromAccountId: account(e.paidFrom === 'drawer' ? '1000' : '1100'),
          }),
        );
        return true;
      });
      return reply.code(isNew ? 201 : 200).send({ id: e.id });
    },
  );

  app.post(
    '/expenses/:id/undo',
    {
      preHandler: manage,
      schema: {
        tags: ['finance'],
        summary: 'Undo an expense recorded by mistake: the opposite entry today, the record stays',
        security: bearer,
        params: idParam,
        body: undoExpenseSchema,
        response: { 200: created, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = await load(tx, req.user, req.params.id);
        const b = await loadBusiness(tx, req.user, businessId);
        const posted = await ledger.entryOfSource(tx, businessId, {
          type: 'expense',
          id: req.params.id,
        });
        await assertNoAssetOn(tx, businessId, posted.id);
        await lockBank(tx, businessId);
        const row = await load(tx, req.user, req.params.id);
        if (row.undoneAt) throw conflict('This is already undone', 'ALREADY_UNDONE');
        const { reason } = req.body;
        const byName = await nameOf(tx, req.user.sub);
        const { today } = placeIn(b, row.locationId);
        const entryDate = today > row.entryDate ? today : row.entryDate;
        const description = `Undone expense: ${reason}`;
        let draft = reversalOf(posted, entryDate, description);
        if (row.cashMovementId) {
          if (await drawerStillCounting(tx, row.cashMovementId))
            await returnToDrawer(tx, row.cashMovementId, {
              orgId: row.orgId,
              locationId: row.locationId,
              amountMinor: row.amountMinor,
              reason: `Expense undone: ${reason}`,
              byName,
            });
          else {
            const account = await ledger.accountsByCode(tx, businessId);
            draft = countedDrawerReversal(posted, entryDate, description, {
              cashAccountId: account('1000'),
              overShortAccountId: account(OVER_SHORT_CODE),
            });
          }
        }
        try {
          await ledger.postInTx(tx, draft);
        } catch (error) {
          if (error instanceof LedgerError)
            throw conflict(`It cannot be undone now: ${error.message}`, error.code);
          throw error;
        }
        await tx
          .update(expenses)
          .set({ undoneAt: new Date(), undoneByName: byName, undoneReason: reason })
          .where(eq(expenses.id, row.id));
        return { id: row.id };
      }),
  );
};
