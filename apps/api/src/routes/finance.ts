import { schema } from '@tably/db/pg';
import {
  accountChangesSchema,
  CASH_CODES,
  cashFlowChoices,
  chartOfAccountsSchema,
  createAccountSchema,
  errorResponseSchema,
  financeAccountSchema,
  generalLedgerQuerySchema,
  generalLedgerSchema,
  journalEntryDetailSchema,
  journalListSchema,
  journalQuerySchema,
  journalNoOf,
  creditNoteNo,
  invoiceNo,
  journalRef,
  journalEntryLabel,
  trialBalanceQuerySchema,
  trialBalanceReportSchema,
  updateAccountSchema,
  uuidSchema,
  type CancelKind,
  type AccountChanges,
  type CashFlowKind,
  type ChartOfAccounts,
  type FinanceAccount,
  type GeneralLedger,
  type JournalEntryDetail,
  type JournalList,
  type ManualForm,
  type TrialBalanceReport,
} from '@tably/domain';
import {
  balancesNewestFirst,
  lineEffect,
  netTrialBalance,
  EXPENSE_CATEGORY_CODES,
  US_HOSPITALITY_CHART,
} from '@tably/ledger';
import { and, asc, count, desc, eq, gte, inArray, lt, lte, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { and2, assertBusinessWide, conflict, isUniqueViolation } from '../authz';
import type { AccessClaims } from '../auth/claims';
import { withTenant, type Db, type Tx } from '../db';
import { AppError, notFound } from '../errors';
import { nameOf } from '../finance/bank';

const {
  accountChanges,
  accounts,
  assetDisposals,
  businesses,
  creditNotes,
  fixedAssets,
  goodsReceipts,
  invoices,
  journalEntries,
  journalLines,
  locations,
  manualEntryRequests,
  menuCategories,
  orderLines,
  orders,
  payments,
  purchaseOrders,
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

/** Codes Tably posts to by itself (the starter chart, but for its everyday expense categories): never archived. */
const BUILT_IN = new Set(
  US_HOSPITALITY_CHART.map((a) => a.code).filter((c) => !EXPENSE_CATEGORY_CODES.includes(c)),
);

/**
 * Accounts that came later than many businesses' charts: one may have such a code for something of its own, which is then
 * not Tably's. Tably's own says so itself.
 */
const CAME_LATER = new Set([
  '1060',
  ...US_HOSPITALITY_CHART.filter((a) => a.purpose).map((a) => a.code),
]);
const postedByTably = (a: { code: string; isSystem: boolean; purpose: string | null }) =>
  a.isSystem || a.purpose !== null || (BUILT_IN.has(a.code) && !CAME_LATER.has(a.code));

/** A bigint sum from Postgres (text) as a number of cents. */
const num = (v: unknown): number => Number(v ?? 0);

/** `ILIKE` pattern for words typed by a person: their own `%` and `_` match themselves. */
const contains = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** The form that made a manual entry (a balance transfer); null for one typed as a journal, and for every other entry. */
const ENTRY_FORM = sql<ManualForm | null>`(select r.form from manual_entry_requests r where r.entry_id = ${journalEntries.id} and r.form is not null)`;

const DEBIT = sql<string>`coalesce(sum(${journalLines.debitMinor}), 0)`;
const CREDIT = sql<string>`coalesce(sum(${journalLines.creditMinor}), 0)`;

/**
 * Finance (phase 5 slice 4): the chart of accounts, the journal, the general ledger and the trial balance. They read
 * the ledger only. `finance:view` reads and `finance:manage` changes accounts, both with access to the whole business
 * (decision 7): a location-scoped member never sees the books.
 */
export const financeRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const view = app.requirePermission('finance:view');
  const manage = app.requirePermission('finance:manage');

  async function requireBusiness(tx: Tx, c: AccessClaims, businessId: string) {
    assertBusinessWide(c, businessId);
    const [row] = await tx
      .select({ id: businesses.id, currency: businesses.currency })
      .from(businesses)
      .where(eq(businesses.id, businessId));
    if (!row) throw notFound('Business not found');
    return row;
  }

  /** A location of the business, for a `locationId` filter. */
  async function requireLocation(tx: Tx, businessId: string, locationId: string | undefined) {
    if (!locationId) return;
    const [row] = await tx
      .select({ id: locations.id })
      .from(locations)
      .where(and(eq(locations.id, locationId), eq(locations.businessId, businessId)));
    if (!row) throw notFound('Location not found');
  }

  async function loadAccounts(tx: Tx, businessId: string, accountId?: string) {
    const rows = await tx
      .select({
        id: accounts.id,
        code: accounts.code,
        name: accounts.name,
        type: accounts.type,
        reportGroup: accounts.reportGroup,
        isSystem: accounts.isSystem,
        isActive: accounts.isActive,
        cashFlow: accounts.cashFlow,
        purpose: accounts.purpose,
        net: sql<string>`coalesce(sum(${journalLines.debitMinor} - ${journalLines.creditMinor}), 0)`,
        lines: count(journalLines.id),
      })
      .from(accounts)
      .leftJoin(journalLines, eq(journalLines.accountId, accounts.id))
      .where(
        and2(
          eq(accounts.businessId, businessId),
          accountId ? eq(accounts.id, accountId) : undefined,
        ),
      )
      .groupBy(accounts.id)
      .orderBy(asc(accounts.code));
    return rows.map(({ net, purpose, ...a }): FinanceAccount => ({
      ...a,
      cashFlow: a.cashFlow as CashFlowKind | null,
      isBuiltIn: postedByTably({ ...a, purpose }),
      balanceMinor: lineEffect(a.type, { debitMinor: num(net), creditMinor: 0 }),
    }));
  }

  async function requireAccount(tx: Tx, c: AccessClaims, accountId: string) {
    const [row] = await tx.select().from(accounts).where(eq(accounts.id, accountId));
    if (!row) throw notFound('Account not found');
    assertBusinessWide(c, row.businessId);
    return row;
  }

  // ─── Chart of accounts ───────────────────────────────────────────────────────

  app.get(
    '/businesses/:businessId/accounts',
    {
      preHandler: view,
      schema: {
        tags: ['finance'],
        summary: 'The chart of accounts with each balance',
        security: bearer,
        params: businessParam,
        response: { 200: chartOfAccountsSchema, ...errors },
      },
    },
    async (req): Promise<ChartOfAccounts> =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        await requireBusiness(tx, req.user, businessId);
        return { businessId, accounts: await loadAccounts(tx, businessId) };
      }),
  );

  app.post(
    '/businesses/:businessId/accounts',
    {
      preHandler: manage,
      schema: {
        tags: ['finance'],
        summary: 'Add an account to the chart',
        security: bearer,
        params: businessParam,
        body: createAccountSchema,
        response: { 201: financeAccountSchema, ...errors },
      },
    },
    async (req, reply) => {
      const { businessId } = req.params;
      try {
        const created = await withTenant(db, req.user.org, async (tx) => {
          const business = await requireBusiness(tx, req.user, businessId);
          const [row] = await tx
            .insert(accounts)
            .values({
              orgId: req.user.org,
              businessId,
              code: req.body.code,
              name: req.body.name,
              type: req.body.type,
              reportGroup: req.body.reportGroup ?? null,
              currency: business.currency,
            })
            .returning({ id: accounts.id });
          const [account] = await loadAccounts(tx, businessId, row!.id);
          return account!;
        });
        return reply.code(201).send(created);
      } catch (err) {
        if (isUniqueViolation(err))
          throw conflict(`There is already an account ${req.body.code}`, 'CODE_TAKEN');
        throw err;
      }
    },
  );

  app.patch(
    '/accounts/:accountId',
    {
      preHandler: manage,
      schema: {
        tags: ['finance'],
        summary: 'Rename, group, archive or restore an account, or say what it is on the cash flow',
        security: bearer,
        params: z.object({ accountId: uuidSchema }),
        body: updateAccountSchema,
        response: { 200: financeAccountSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const row = await requireAccount(tx, req.user, req.params.accountId);
        const patch = req.body;
        const renamed = patch.name !== undefined && patch.name !== row.name;
        if (row.isSystem && (renamed || patch.isActive === false))
          throw conflict(
            `${row.code} ${row.name} is fed only by Tably's own postings: it cannot be renamed or archived`,
            'ACCOUNT_LOCKED',
          );
        if (patch.cashFlow !== undefined && patch.cashFlow !== row.cashFlow) {
          if (row.isSystem || CASH_CODES.includes(row.code))
            throw conflict(
              `What ${row.code} ${row.name} is on the cash flow statement is fixed`,
              'ACCOUNT_LOCKED',
            );
          if (patch.cashFlow && !cashFlowChoices(row.type).includes(patch.cashFlow))
            throw new AppError(400, 'NOT_AN_ASSET', 'Only an asset can count as cash');
        }
        if (patch.isActive === false && row.isActive) {
          if (postedByTably(row))
            throw conflict(
              `Tably posts to ${row.code} ${row.name}: it cannot be archived`,
              'ACCOUNT_LOCKED',
            );
          const [current] = await loadAccounts(tx, row.businessId, row.id);
          if (current!.balanceMinor !== 0)
            throw conflict(
              'Only an account with a zero balance can be archived',
              'ACCOUNT_HAS_BALANCE',
            );
          const [category] = await tx
            .select({ name: menuCategories.name })
            .from(menuCategories)
            .where(eq(menuCategories.revenueAccountId, row.id))
            .limit(1);
          const [line] = await tx
            .select({ id: orderLines.id })
            .from(orderLines)
            .innerJoin(orders, eq(orders.id, orderLines.orderId))
            .where(and(eq(orderLines.revenueAccountId, row.id), eq(orders.status, 'open')))
            .limit(1);
          if (category || line)
            throw conflict(
              category
                ? `The menu category ${category.name} posts its sales here`
                : 'An open order posts its sales here',
              'ACCOUNT_IN_USE',
            );
        }
        await tx
          .update(accounts)
          .set({
            ...(patch.name !== undefined ? { name: patch.name } : {}),
            ...(patch.reportGroup !== undefined ? { reportGroup: patch.reportGroup } : {}),
            ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
            ...(patch.cashFlow !== undefined ? { cashFlow: patch.cashFlow } : {}),
            updatedAt: new Date(),
          })
          .where(eq(accounts.id, row.id));
        const [saved] = await tx.select().from(accounts).where(eq(accounts.id, row.id));
        const changed = (
          [
            ['name', row.name, saved!.name],
            ['report_group', row.reportGroup, saved!.reportGroup],
            ['cash_flow', row.cashFlow, saved!.cashFlow],
            ['is_active', String(row.isActive), String(saved!.isActive)],
          ] as const
        ).filter(([, before, after]) => before !== after);
        if (changed.length > 0) {
          const byName = await nameOf(tx, req.user.sub);
          await tx.insert(accountChanges).values(
            changed.map(([field, before, after]) => ({
              orgId: req.user.org,
              businessId: row.businessId,
              accountId: row.id,
              field,
              before,
              after,
              byMembershipId: req.user.mid,
              byName,
            })),
          );
        }
        const [account] = await loadAccounts(tx, row.businessId, row.id);
        return account!;
      }),
  );

  app.get(
    '/accounts/:accountId/changes',
    {
      preHandler: view,
      schema: {
        tags: ['finance'],
        summary: 'Who changed an account, what and when, newest first',
        security: bearer,
        params: z.object({ accountId: uuidSchema }),
        response: { 200: accountChangesSchema, ...errors },
      },
    },
    async (req): Promise<AccountChanges> =>
      withTenant(db, req.user.org, async (tx) => {
        const { id } = await requireAccount(tx, req.user, req.params.accountId);
        const rows = await tx
          .select()
          .from(accountChanges)
          .where(eq(accountChanges.accountId, id))
          .orderBy(desc(accountChanges.createdAt), desc(accountChanges.id))
          .limit(20);
        return {
          changes: rows.map((r) => ({
            id: r.id,
            field: r.field as AccountChanges['changes'][number]['field'],
            before: r.before,
            after: r.after,
            byName: r.byName,
            at: r.createdAt.toISOString(),
          })),
        };
      }),
  );

  // ─── Journal ─────────────────────────────────────────────────────────────────

  const entryColumns = {
    id: journalEntries.id,
    entryNo: journalEntries.entryNo,
    entryDate: journalEntries.entryDate,
    description: journalEntries.description,
    sourceType: journalEntries.sourceType,
    sourceId: journalEntries.sourceId,
    locationId: journalEntries.locationId,
    locationName: locations.name,
    reversesEntryId: journalEntries.reversesEntryId,
    form: ENTRY_FORM,
    // How it was cancelled, or what it cancels: the entry changed or deleted, its automatic reversal, and their
    // opposites (at most one request names an entry in any of these ways).
    cancelled: sql<CancelKind | null>`(select r.cancels from manual_entry_requests r
      where r.cancels is not null and r.status = 'posted' and (r.reverses_entry_id in (${journalEntries.id}, ${journalEntries.reversesEntryId})
        or r.auto_reversal_entry_id = ${journalEntries.id}) limit 1)`,
    postedAt: journalEntries.postedAt,
    totalMinor: sql<string>`(select coalesce(sum(jl.debit_minor), 0) from journal_lines jl where jl.entry_id = ${journalEntries.id})`,
  };
  type EntryRow = { [K in keyof typeof entryColumns]: unknown } & {
    id: string;
    entryNo: number | null;
    entryDate: string;
    description: string;
    sourceType: string | null;
    sourceId: string | null;
    locationId: string | null;
    locationName: string | null;
    reversesEntryId: string | null;
    form: ManualForm | null;
    cancelled: CancelKind | null;
    postedAt: Date;
  };
  const toRow = (r: EntryRow) => ({
    id: r.id,
    number: r.entryNo ?? 0,
    ref: journalRef(r.entryNo ?? 0),
    entryDate: r.entryDate,
    description: r.description,
    sourceType: r.sourceType,
    sourceId: r.sourceId,
    form: r.form,
    locationId: r.locationId,
    locationName: r.locationName,
    totalMinor: num(r.totalMinor),
    reversesEntryId: r.reversesEntryId,
    cancelled: r.cancelled,
    postedAt: r.postedAt.toISOString(),
  });

  /** Entries of the business that a change or a deletion cancelled, with what cancels them. */
  const isCancelled = (businessId: string) => {
    const by = sql`from manual_entry_requests r where r.business_id = ${businessId} and r.cancels is not null and r.status = 'posted'`;
    return sql`(${journalEntries.id} in (select r.reverses_entry_id ${by})
      or coalesce(${journalEntries.reversesEntryId} in (select r.reverses_entry_id ${by}), false)
      or ${journalEntries.id} in (select r.auto_reversal_entry_id ${by} and r.auto_reversal_entry_id is not null))`;
  };

  app.get(
    '/businesses/:businessId/journal',
    {
      preHandler: view,
      schema: {
        tags: ['finance'],
        summary: 'Journal entries of a range, newest first, searchable',
        security: bearer,
        params: businessParam,
        querystring: journalQuerySchema,
        response: { 200: journalListSchema, ...errors },
      },
    },
    async (req): Promise<JournalList> =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const { from, to, locationId, accountId, q, offset, limit, hideCancelled } = req.query;
        if (from > to) throw new AppError(400, 'BAD_RANGE', 'The range ends before it starts');
        await requireBusiness(tx, req.user, businessId);
        await requireLocation(tx, businessId, locationId);
        const number = q ? journalNoOf(q) : null;
        const asked = and2(
          eq(journalEntries.businessId, businessId),
          gte(journalEntries.entryDate, from),
          lte(journalEntries.entryDate, to),
          locationId ? eq(journalEntries.locationId, locationId) : undefined,
          accountId
            ? sql`exists (select 1 from journal_lines jl where jl.entry_id = ${journalEntries.id} and jl.account_id = ${accountId})`
            : undefined,
          q
            ? number !== null
              ? sql`(${journalEntries.description} ilike ${contains(q)} or ${journalEntries.entryNo} = ${number})`
              : sql`${journalEntries.description} ilike ${contains(q)}`
            : undefined,
        );
        const cancelled = isCancelled(businessId);
        const where = hideCancelled ? and2(asked, sql`not ${cancelled}`) : asked;
        const [{ total, cancelledHidden } = { total: 0, cancelledHidden: 0 }] = await tx
          .select({
            total: hideCancelled
              ? sql<number>`(count(*) filter (where not ${cancelled}))::int`
              : count(),
            cancelledHidden: hideCancelled
              ? sql<number>`(count(*) filter (where ${cancelled}))::int`
              : sql<number>`0`,
          })
          .from(journalEntries)
          .where(asked);
        const rows = await tx
          .select(entryColumns)
          .from(journalEntries)
          .leftJoin(locations, eq(locations.id, journalEntries.locationId))
          .where(where)
          .orderBy(desc(journalEntries.entryDate), desc(journalEntries.entryNo))
          .limit(limit)
          .offset(offset);
        return {
          businessId,
          from,
          to,
          entries: rows.map((r) => toRow(r as EntryRow)),
          total,
          cancelledHidden,
          offset,
          limit,
        };
      }),
  );

  /**
   * What was done to a manual entry (or by it): the change or deletion it belongs to, the entry it corrects, and whether
   * it can still be changed or deleted.
   */
  async function historyOf(tx: Tx, e: EntryRow) {
    if (e.sourceType !== 'manual')
      return { cancellation: null, corrects: null, open: false } as const;
    const r = manualEntryRequests;
    // The entry somebody typed: this one, or the one that it (or the automatic reversal it cancels) reverses.
    const [typed] = await tx
      .select()
      .from(r)
      .where(
        and(
          eq(r.kind, 'entry'),
          or(
            eq(r.entryId, e.id),
            eq(r.autoReversalEntryId, e.id),
            e.reversesEntryId ? eq(r.entryId, e.reversesEntryId) : undefined,
            e.reversesEntryId ? eq(r.autoReversalEntryId, e.reversesEntryId) : undefined,
          ),
        ),
      );
    if (!typed?.entryId) return { cancellation: null, corrects: null, open: false } as const;
    const [reversal] = await tx
      .select()
      .from(r)
      .where(and(eq(r.reversesEntryId, typed.entryId), inArray(r.status, ['pending', 'posted'])));
    const [corrected] = await tx
      .select({ entryId: r.entryId })
      .from(r)
      .where(eq(r.correctsEntryId, typed.entryId));
    const ids = [
      typed.entryId,
      typed.autoReversalEntryId,
      typed.correctsEntryId,
      reversal?.entryId,
      reversal?.autoReversalEntryId,
      corrected?.entryId,
    ].filter((x): x is string => !!x);
    const numbers = await tx
      .select({ id: journalEntries.id, no: journalEntries.entryNo })
      .from(journalEntries)
      .where(inArray(journalEntries.id, ids));
    const link = (id: string | null | undefined) =>
      id ? { id, ref: journalRef(numbers.find((n) => n.id === id)?.no ?? 0) } : null;
    return {
      cancellation:
        reversal?.cancels && reversal.status === 'posted'
          ? {
              how: reversal.cancels as CancelKind,
              byName: reversal.decidedByName ?? reversal.requestedByName,
              at: (reversal.decidedAt ?? reversal.requestedAt).toISOString(),
              reason: reversal.note ?? '',
              original: link(typed.entryId)!,
              opposite: link(reversal.entryId)!,
              autoReversal: link(typed.autoReversalEntryId),
              autoOpposite: link(reversal.autoReversalEntryId),
              corrected: link(corrected?.entryId),
            }
          : null,
      corrects: typed.entryId === e.id ? link(typed.correctsEntryId) : null,
      open: typed.entryId === e.id && !reversal,
    };
  }

  /** "Order #431", "PO-0012", ... read from the record that posted the entry. */
  async function sourceOf(
    tx: Tx,
    e: Pick<EntryRow, 'sourceType' | 'sourceId' | 'form'>,
  ): Promise<{ label: string; refId: string | null } | null> {
    const { sourceType: type, sourceId: id } = e;
    if (!type || !id) return null;
    const uuid = uuidSchema.safeParse(id).success ? id : null;
    if (type === 'order' && uuid) {
      const [o] = await tx
        .select({ n: orders.orderNumber })
        .from(orders)
        .where(eq(orders.id, uuid));
      if (o) return { label: `Order #${o.n}`, refId: uuid };
    }
    if (type === 'refund' && uuid) {
      const [r] = await tx
        .select({ orderId: orders.id, n: orders.orderNumber })
        .from(payments)
        .innerJoin(orders, eq(orders.id, payments.orderId))
        .where(eq(payments.id, uuid));
      if (r) return { label: `Refund on order #${r.n}`, refId: r.orderId };
    }
    if (type === 'invoice' && uuid) {
      const [i] = await tx
        .select({ n: invoices.number })
        .from(invoices)
        .where(eq(invoices.id, uuid));
      if (i?.n) return { label: `Invoice ${invoiceNo(i.n)}`, refId: uuid };
    }
    if (type === 'credit_note' && uuid) {
      const [n] = await tx
        .select({ no: creditNotes.number, invoiceId: creditNotes.invoiceId, of: invoices.number })
        .from(creditNotes)
        .innerJoin(invoices, eq(invoices.id, creditNotes.invoiceId))
        .where(eq(creditNotes.id, uuid));
      if (n)
        return {
          label: `Credit note ${creditNoteNo(n.no)} for ${invoiceNo(n.of!)}`,
          refId: n.invoiceId,
        };
    }
    if (type === 'goods_receipt' && uuid) {
      const [r] = await tx
        .select({ poId: purchaseOrders.id, n: purchaseOrders.number })
        .from(goodsReceipts)
        .innerJoin(purchaseOrders, eq(purchaseOrders.id, goodsReceipts.orderId))
        .where(eq(goodsReceipts.id, uuid));
      if (r) return { label: `Delivery on PO-${String(r.n).padStart(4, '0')}`, refId: r.poId };
    }
    if (
      (type === 'fixed_asset' || type === 'fixed_asset_undo' || type === 'asset_disposal') &&
      uuid
    ) {
      const [sale] =
        type === 'asset_disposal'
          ? await tx
              .select({ assetId: assetDisposals.assetId })
              .from(assetDisposals)
              .where(eq(assetDisposals.id, uuid))
          : [];
      const [a] = await tx
        .select({ id: fixedAssets.id, name: fixedAssets.name })
        .from(fixedAssets)
        .where(eq(fixedAssets.id, sale?.assetId ?? uuid));
      if (a) return { label: `${journalEntryLabel(e)}: ${a.name}`, refId: a.id };
    }
    return { label: journalEntryLabel(e), refId: id };
  }

  app.get(
    '/journal-entries/:entryId',
    {
      preHandler: view,
      schema: {
        tags: ['finance'],
        summary: 'One journal entry with its lines, its source and its reversals',
        security: bearer,
        params: z.object({ entryId: uuidSchema }),
        response: { 200: journalEntryDetailSchema, ...errors },
      },
    },
    async (req): Promise<JournalEntryDetail> =>
      withTenant(db, req.user.org, async (tx) => {
        const [row] = await tx
          .select({ ...entryColumns, businessId: journalEntries.businessId })
          .from(journalEntries)
          .leftJoin(locations, eq(locations.id, journalEntries.locationId))
          .where(eq(journalEntries.id, req.params.entryId));
        if (!row) throw notFound('Journal entry not found');
        assertBusinessWide(req.user, row.businessId);
        const lines = await tx
          .select({
            lineNo: journalLines.lineNo,
            accountId: journalLines.accountId,
            code: accounts.code,
            name: accounts.name,
            debitMinor: journalLines.debitMinor,
            creditMinor: journalLines.creditMinor,
            memo: journalLines.memo,
          })
          .from(journalLines)
          .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
          .where(eq(journalLines.entryId, row.id))
          .orderBy(asc(journalLines.lineNo));
        const reversedBy = await tx
          .select({
            id: journalEntries.id,
            entryNo: journalEntries.entryNo,
            entryDate: journalEntries.entryDate,
          })
          .from(journalEntries)
          .where(eq(journalEntries.reversesEntryId, row.id))
          .orderBy(asc(journalEntries.entryNo));
        const [reversed] = row.reversesEntryId
          ? await tx
              .select({ id: journalEntries.id, entryNo: journalEntries.entryNo })
              .from(journalEntries)
              .where(eq(journalEntries.id, row.reversesEntryId))
          : [];
        const source = await sourceOf(tx, row as EntryRow);
        const { open, ...history } = await historyOf(tx, row as EntryRow);
        return {
          businessId: row.businessId,
          entry: toRow(row as EntryRow),
          lines,
          source: source ? { ...source, day: row.entryDate } : null,
          reverses: reversed ? { id: reversed.id, ref: journalRef(reversed.entryNo ?? 0) } : null,
          reversedBy: reversedBy.map((r) => ({
            id: r.id,
            entryDate: r.entryDate,
            ref: journalRef(r.entryNo ?? 0),
          })),
          ...history,
          canChange: open && req.user.perms.includes('finance:edit_posted'),
          canDelete: open && req.user.perms.includes('finance:delete_posted'),
        };
      }),
  );

  // ─── General ledger and trial balance ────────────────────────────────────────

  app.get(
    '/businesses/:businessId/general-ledger',
    {
      preHandler: view,
      schema: {
        tags: ['finance'],
        summary: "One account's lines over a range with the running balance",
        security: bearer,
        params: businessParam,
        querystring: generalLedgerQuerySchema,
        response: { 200: generalLedgerSchema, ...errors },
      },
    },
    async (req): Promise<GeneralLedger> =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const { accountId, from, to, locationId, limit } = req.query;
        if (from > to) throw new AppError(400, 'BAD_RANGE', 'The range ends before it starts');
        await requireBusiness(tx, req.user, businessId);
        await requireLocation(tx, businessId, locationId);
        const [account] = await tx
          .select()
          .from(accounts)
          .where(and(eq(accounts.id, accountId), eq(accounts.businessId, businessId)));
        if (!account) throw notFound('Account not found');

        const of = (...more: ReturnType<typeof and2>[]) =>
          and2(
            eq(journalLines.accountId, accountId),
            locationId ? eq(journalEntries.locationId, locationId) : undefined,
            ...more,
          );
        const [before] = await tx
          .select({ debit: DEBIT, credit: CREDIT })
          .from(journalLines)
          .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
          .where(of(lt(journalEntries.entryDate, from)));
        const inRange = of(gte(journalEntries.entryDate, from), lte(journalEntries.entryDate, to));
        const [range] = await tx
          .select({
            debit: DEBIT,
            credit: CREDIT,
            debitLines: sql<string>`count(*) filter (where ${journalLines.debitMinor} > 0)`,
            creditLines: sql<string>`count(*) filter (where ${journalLines.creditMinor} > 0)`,
          })
          .from(journalLines)
          .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
          .where(inRange);
        const lines = await tx
          .select({
            entryId: journalEntries.id,
            entryNo: journalEntries.entryNo,
            entryDate: journalEntries.entryDate,
            description: journalEntries.description,
            memo: journalLines.memo,
            sourceType: journalEntries.sourceType,
            locationName: locations.name,
            debitMinor: journalLines.debitMinor,
            creditMinor: journalLines.creditMinor,
          })
          .from(journalLines)
          .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
          .leftJoin(locations, eq(locations.id, journalEntries.locationId))
          .where(inRange)
          .orderBy(
            desc(journalEntries.entryDate),
            desc(journalEntries.entryNo),
            desc(journalLines.lineNo),
          )
          .limit(limit);

        const debitMinor = num(range?.debit);
        const creditMinor = num(range?.credit);
        const openingMinor = lineEffect(account.type, {
          debitMinor: num(before?.debit),
          creditMinor: num(before?.credit),
        });
        const closingMinor = openingMinor + lineEffect(account.type, { debitMinor, creditMinor });
        const balances = balancesNewestFirst(account.type, closingMinor, lines);
        const debitLines = num(range?.debitLines);
        const creditLines = num(range?.creditLines);
        return {
          businessId,
          account: {
            id: account.id,
            code: account.code,
            name: account.name,
            type: account.type,
            reportGroup: account.reportGroup,
            isSystem: account.isSystem,
            isBuiltIn: postedByTably(account),
            isActive: account.isActive,
            cashFlow: account.cashFlow as CashFlowKind | null,
          },
          from,
          to,
          openingMinor,
          debitMinor,
          creditMinor,
          closingMinor,
          debitLines,
          creditLines,
          rows: lines.map(({ entryNo, ...l }, i) => ({
            ...l,
            ref: journalRef(entryNo ?? 0),
            balanceMinor: balances[i]!,
          })),
          omitted: Math.max(0, debitLines + creditLines - lines.length),
        };
      }),
  );

  app.get(
    '/businesses/:businessId/trial-balance',
    {
      preHandler: view,
      schema: {
        tags: ['finance'],
        summary: 'Every account balance as of a day, debits and credits',
        security: bearer,
        params: businessParam,
        querystring: trialBalanceQuerySchema,
        response: { 200: trialBalanceReportSchema, ...errors },
      },
    },
    async (req): Promise<TrialBalanceReport> =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const { asOf, locationId } = req.query;
        await requireBusiness(tx, req.user, businessId);
        await requireLocation(tx, businessId, locationId);
        const totals = await tx
          .select({
            accountId: accounts.id,
            code: accounts.code,
            name: accounts.name,
            type: accounts.type,
            debit: DEBIT,
            credit: CREDIT,
          })
          .from(journalLines)
          .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
          .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
          .where(
            and2(
              eq(journalEntries.businessId, businessId),
              lte(journalEntries.entryDate, asOf),
              locationId ? eq(journalEntries.locationId, locationId) : undefined,
            ),
          )
          .groupBy(accounts.id);
        const tb = netTrialBalance(
          totals.map(({ debit, credit, ...t }) => ({
            ...t,
            debitMinor: num(debit),
            creditMinor: num(credit),
          })),
        );
        return {
          businessId,
          asOf,
          rows: tb.rows.map((r) => ({
            accountId: r.accountId,
            code: r.code,
            name: r.name,
            type: r.type,
            debitMinor: r.debitMinor,
            creditMinor: r.creditMinor,
          })),
          totalDebitMinor: tb.totalDebitMinor,
          totalCreditMinor: tb.totalCreditMinor,
          balanced: tb.balanced,
        };
      }),
  );
};
