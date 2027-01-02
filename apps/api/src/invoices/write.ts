import { schema } from '@tably/db/pg';
import {
  BILL_LINE_PROBLEM,
  creditNoteNo,
  creditOf,
  creditProblemText,
  creditProblems,
  invoiceNo,
  invoiceTotals,
  tradingDay,
  type CurrencyCode,
  type InvoicePrinted,
  type InvoiceLineInput,
  type IssueInvoice,
  type NewCreditNote,
  type NewInvoice,
  type UpdateInvoice,
} from '@tably/domain';
import { creditNoteEntry, invoiceEntry } from '@tably/ledger';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { sha256 } from '../auth/crypto';
import type { AccessClaims } from '../auth/claims';
import { assertLocationAccess, conflict } from '../authz';
import {
  customerIn,
  keptId,
  loadAccounts,
  lockAccount,
  posCreditOf,
  type Account,
} from '../customers/accounts';
import { exemptionOf, type CustomerDb } from '../customers/merge';
import type { Tx } from '../db';
import { AppError, forbidden, notFound } from '../errors';
import { nameOf } from '../finance/bank';
import { assertVenue } from '../head-office';
import type { LedgerService } from '../ledger/ledger-service';
import { listBills, type PaperBill } from './bills';
import { salesAccounts, settingsOf, takeNumber } from './settings';

/*
 * What changes an invoice (docs/phase-9-plan.md §7). Whoever moves what a customer owes holds the account first, then the
 * invoice, then the numbers: so a number taken is always used, and the balance checked is the one that changes.
 */

const {
  accounts,
  businesses,
  creditNoteLines,
  creditNotes,
  invoiceBills,
  invoiceLines,
  invoices,
  locations,
  taxCategories,
} = schema;
export type InvoiceDb = typeof invoices.$inferSelect;
type LocationDb = typeof locations.$inferSelect;

const todayAt = (l: LocationDb) => tradingDay(new Date(), l.timezone, l.dayRolloverHour);

/** The invoice and its venue, checked against the caller. */
export async function reachInvoice(tx: Tx, c: AccessClaims, id: string, lock = false) {
  const query = tx.select().from(invoices).where(eq(invoices.id, id));
  const [invoice] = await (lock ? query.for('update') : query);
  if (!invoice) throw notFound('Invoice not found');
  const [location] = await tx.select().from(locations).where(eq(locations.id, invoice.locationId));
  assertLocationAccess(c, location!);
  return { invoice, location: location! };
}

/** The same, held with the customer's account (the kept one's, also when a merge got in between). */
async function holdInvoice(tx: Tx, c: AccessClaims, id: string) {
  const { invoice } = await reachInvoice(tx, c, id);
  let customerId = await keptId(tx, invoice.customerId);
  await lockAccount(tx, customerId);
  const now = await keptId(tx, invoice.customerId);
  if (now !== customerId) await lockAccount(tx, (customerId = now));
  return { ...(await reachInvoice(tx, c, id, true)), customerId };
}

const noAccount = (name: string) =>
  conflict(
    `${name} has no guest credit account: open one first, the invoice goes on it`,
    'NO_CREDIT_ACCOUNT',
  );

export function exemptOr409(customer: CustomerDb) {
  const exempt = exemptionOf(customer);
  if (!exempt)
    throw conflict(
      `${customer.name} pays sales tax: write the reason and the certificate on their page first`,
      'NOT_EXEMPT',
    );
  return exempt;
}

type LineDb = Omit<typeof invoiceLines.$inferInsert, 'invoiceId' | 'orgId'>;

async function checkAccounts(tx: Tx, businessId: string, ids: readonly string[]) {
  const may = new Set((await salesAccounts(tx, businessId)).map((a) => a.id));
  if (ids.some((id) => !may.has(id)))
    throw new AppError(
      400,
      'NOT_A_SALES_ACCOUNT',
      'A line can only go to an account of sales that is in use',
    );
}

/** The typed lines worked out here, whatever the form showed, with the rate as it is now. */
export async function workOut(
  tx: Tx,
  businessId: string,
  lines: readonly InvoiceLineInput[],
  noTax: boolean,
) {
  await checkAccounts(
    tx,
    businessId,
    lines.map((l) => l.accountId),
  );
  const rates = new Map(
    (
      await tx
        .select()
        .from(taxCategories)
        .where(and(eq(taxCategories.businessId, businessId), eq(taxCategories.isActive, true)))
    ).map((r) => [r.id, r]),
  );
  const rated = lines.map((l) => {
    const rate = l.taxCategoryId === null ? null : rates.get(l.taxCategoryId);
    if (rate === undefined)
      throw new AppError(400, 'UNKNOWN_TAX_RATE', 'Choose one of the tax rates of this business');
    return { ...l, taxName: rate?.name ?? null, taxRatePpm: rate?.ratePpm ?? 0 };
  });
  const worked = invoiceTotals(rated, noTax);
  if (worked.problem) throw new AppError(400, worked.problem, BILL_LINE_PROBLEM[worked.problem]);
  return {
    rows: rated.map((l, i): LineDb => ({
      lineNo: i + 1,
      description: l.description,
      accountId: l.accountId,
      qtyMilli: l.qtyMilli,
      unitPriceMinor: l.unitPriceMinor,
      discountPpm: l.discountPpm ?? null,
      discountMinor: worked.lines[i]!.discountMinor,
      taxCategoryId: l.taxCategoryId,
      taxName: l.taxName,
      taxRatePpm: l.taxRatePpm,
      netMinor: worked.lines[i]!.netMinor,
      taxMinor: worked.lines[i]!.taxMinor,
      totalMinor: worked.lines[i]!.totalMinor,
    })),
    netMinor: worked.netMinor,
    taxMinor: worked.taxMinor,
    totalMinor: worked.totalMinor,
  };
}

/** The tax rates on these lines that are another rate now, or no longer in use, by name. */
export async function changedRates(
  tx: Tx,
  lines: readonly { taxCategoryId: string | null; taxName: string | null; taxRatePpm: number }[],
): Promise<string[]> {
  const ids = [...new Set(lines.flatMap((l) => l.taxCategoryId ?? []))];
  if (ids.length === 0) return [];
  const now = new Map(
    (await tx.select().from(taxCategories).where(inArray(taxCategories.id, ids))).map((r) => [
      r.id,
      r,
    ]),
  );
  return [
    ...new Set(
      lines.flatMap((l) => {
        const rate = l.taxCategoryId ? now.get(l.taxCategoryId) : undefined;
        return l.taxCategoryId && (!rate?.isActive || rate.ratePpm !== l.taxRatePpm)
          ? [l.taxName ?? 'Sales tax']
          : [];
      }),
    ),
  ];
}

const sumOf = (bills: readonly PaperBill[]) => ({
  netMinor: bills.reduce((n, b) => n + b.netMinor, 0),
  taxMinor: bills.reduce((n, b) => n + b.taxMinor, 0),
  totalMinor: bills.reduce((n, b) => n + b.totalMinor, 0),
});

/** What a draft becomes: checked, worked out, with its lines or its bills. */
async function draftOf(
  tx: Tx,
  c: AccessClaims,
  businessId: string,
  b: NewInvoice | (UpdateInvoice & { kind: 'sale' | 'bills' }),
) {
  const [loc] = await tx.select().from(locations).where(eq(locations.id, b.locationId));
  if (!loc || loc.businessId !== businessId) throw notFound('Location not found');
  assertLocationAccess(c, loc);
  await assertVenue(tx, loc.id);
  // Held, so a customer being deleted leaves no draft behind.
  await lockAccount(tx, await keptId(tx, b.customerId));
  const customer = await customerIn(tx, businessId, await keptId(tx, b.customerId));
  if (!(await loadAccounts(tx, businessId, [customer.id])).has(customer.id))
    throw noAccount(customer.name);
  const head = {
    locationId: loc.id,
    customerId: customer.id,
    theirOrderNo: b.theirOrderNo,
    dueDays: b.dueDays,
    note: b.note,
    noTax: b.kind === 'sale' && b.noTax,
  };
  if (b.kind === 'bills') {
    if (!b.orderIds) throw new AppError(400, 'NOTHING_TO_INVOICE', 'Choose the bills it is for');
    const bills = await listBills(tx, businessId, customer.id, b.orderIds);
    return { head: { ...head, ...sumOf(bills), lineCount: bills.length }, lines: [], bills };
  }
  if (!b.lines) throw new AppError(400, 'NOTHING_TO_INVOICE', 'Add a line');
  if (b.noTax) exemptOr409(customer);
  const { rows, ...amounts } = await workOut(tx, businessId, b.lines, b.noTax);
  if (amounts.totalMinor <= 0)
    throw new AppError(400, 'NOTHING_TO_INVOICE', 'An invoice for $0.00 asks for nothing');
  return { head: { ...head, ...amounts, lineCount: rows.length }, lines: rows, bills: [] };
}

async function writeParts(
  tx: Tx,
  c: AccessClaims,
  invoiceId: string,
  customerId: string,
  parts: { lines: readonly LineDb[]; bills: readonly PaperBill[] },
  live = false,
) {
  if (parts.lines.length)
    await tx
      .insert(invoiceLines)
      .values(parts.lines.map((l) => ({ ...l, invoiceId, orgId: c.org })));
  if (parts.bills.length)
    await tx
      .insert(invoiceBills)
      .values(parts.bills.map((b) => ({ ...b, invoiceId, orgId: c.org, customerId, live })));
}

/** A new draft. It takes no number and posts nothing. The same form sent twice makes one. */
export async function createDraft(
  tx: Tx,
  c: AccessClaims,
  businessId: string,
  b: NewInvoice,
): Promise<{ isNew: boolean }> {
  const formHash = sha256(JSON.stringify(b));
  const again = async () => {
    const [row] = await tx.select().from(invoices).where(eq(invoices.id, b.id));
    if (!row) return false;
    if (row.businessId !== businessId || row.formHash !== formHash)
      throw conflict('That invoice was saved before with something else on it', 'INVOICE_EXISTS');
    await reachInvoice(tx, c, b.id);
    return true;
  };
  if (await again()) return { isNew: false };
  const { head, lines, bills } = await draftOf(tx, c, businessId, b);
  const byName = await nameOf(tx, c.sub);
  const [row] = await tx
    .insert(invoices)
    .values({
      id: b.id,
      orgId: c.org,
      businessId,
      kind: b.kind,
      ...head,
      formHash,
      createdByUserId: c.sub,
      createdByName: byName,
      updatedByName: byName,
    })
    .onConflictDoNothing()
    .returning({ id: invoices.id });
  // The other copy of the form got in first.
  if (!row) {
    if (await again()) return { isNew: false };
    throw conflict('That id belongs to another record', 'INVOICE_EXISTS');
  }
  await writeParts(tx, c, b.id, head.customerId, { lines, bills });
  return { isNew: true };
}

function assertDraft(i: InvoiceDb, version?: number) {
  if (i.status === 'issued' || i.status === 'withdrawn')
    throw conflict(`This is ${invoiceNo(i.number!)} now: it is issued`, 'ALREADY_ISSUED');
  if (i.status === 'discarded')
    throw conflict(`${i.closedByName} threw this draft away`, 'INVOICE_CHANGED');
  if (version !== undefined && version !== i.version)
    throw conflict(`${i.updatedByName} changed this draft since: look again`, 'INVOICE_CHANGED');
}

async function clearParts(tx: Tx, invoiceId: string) {
  await tx.delete(invoiceLines).where(eq(invoiceLines.invoiceId, invoiceId));
  await tx.delete(invoiceBills).where(eq(invoiceBills.invoiceId, invoiceId));
}

export async function updateDraft(tx: Tx, c: AccessClaims, id: string, b: UpdateInvoice) {
  const { invoice: seen } = await reachInvoice(tx, c, id);
  // Accounts before the invoice, as in issuing it; two of them in order.
  const held = [await keptId(tx, seen.customerId), await keptId(tx, b.customerId)].sort();
  for (const customerId of new Set(held)) await lockAccount(tx, customerId);
  const { invoice } = await reachInvoice(tx, c, id, true);
  assertDraft(invoice, b.version);
  const { head, lines, bills } = await draftOf(tx, c, invoice.businessId, {
    ...b,
    kind: invoice.kind,
  });
  await clearParts(tx, id);
  await tx
    .update(invoices)
    .set({ ...head, version: invoice.version + 1, updatedByName: await nameOf(tx, c.sub) })
    .where(eq(invoices.id, id));
  await writeParts(tx, c, id, head.customerId, { lines, bills });
}

export async function discardDraft(tx: Tx, c: AccessClaims, id: string) {
  const { invoice } = await reachInvoice(tx, c, id, true);
  if (invoice.status === 'discarded') return;
  assertDraft(invoice);
  await tx
    .update(invoices)
    .set({ status: 'discarded', closedAt: new Date(), closedByName: await nameOf(tx, c.sub) })
    .where(eq(invoices.id, id));
}

/** What is printed, kept with the invoice: a new address or bank changes no old one. */
export async function printedOf(
  tx: Tx,
  customer: CustomerDb,
  loc: LocationDb,
  howToPay: string | null,
): Promise<{ printed: InvoicePrinted; currency: CurrencyCode }> {
  const [biz] = await tx.select().from(businesses).where(eq(businesses.id, loc.businessId));
  const address = [loc.addressLine1, [loc.city, loc.postcode].filter(Boolean).join(' ')]
    .filter(Boolean)
    .join('\n');
  return {
    currency: biz!.currency as CurrencyCode,
    printed: {
      seller: {
        name: biz!.name,
        legalName: biz!.legalName,
        address: address || null,
        taxNumber: biz!.taxNumber,
      },
      customer: {
        name: customer.name,
        address: customer.billingAddress,
        taxNumber: customer.taxNumber,
      },
      howToPay,
    },
  };
}

/** Over the limit or on hold needs somebody who decides about accounts, and who was told. */
function assertCredit(c: AccessClaims, account: Account, amountMinor: number, told: boolean) {
  const credit = posCreditOf(account)!;
  const problems = creditProblems(credit, amountMinor);
  if (problems.length === 0) return;
  const why = problems.map((p) => creditProblemText(p, credit)).join(', and ');
  if (!c.perms.includes('customers:manage'))
    throw forbidden(`A manager has to issue this one: ${why}`, 'APPROVAL_REQUIRED');
  if (!told) throw conflict(`Issue it all the same? Look: ${why}`, 'OVER_LIMIT');
}

/**
 * Issues a draft as it was seen: it gets the next number and never changes again. A typed one posts its sale on its day;
 * one for bills posts nothing. Asked twice, the first answer stands.
 */
export async function issueInvoice(
  tx: Tx,
  ledger: LedgerService,
  c: AccessClaims,
  id: string,
  b: IssueInvoice,
): Promise<void> {
  const { invoice: i, location, customerId } = await holdInvoice(tx, c, id);
  if (
    i.status === 'issued' &&
    i.version === b.version + 1 &&
    i.entryDate === b.day &&
    i.dueOn === b.dueOn
  )
    return;
  assertDraft(i, b.version);
  const today = todayAt(location);
  if (b.day > today)
    throw new AppError(400, 'BAD_DATE', 'An invoice cannot be dated in the future');
  if (b.dueOn < b.day)
    throw new AppError(400, 'BAD_DATE', 'It cannot be due before the invoice day');
  await assertVenue(tx, location.id);
  const customer = await customerIn(tx, i.businessId, customerId);
  const account = (await loadAccounts(tx, i.businessId, [customerId])).get(customerId);
  if (!account) throw noAccount(customer.name);
  const exempt = i.noTax ? exemptOr409(customer) : null;
  const lines = await tx
    .select()
    .from(invoiceLines)
    .where(eq(invoiceLines.invoiceId, id))
    .orderBy(asc(invoiceLines.lineNo));
  if (i.kind === 'sale') {
    await checkAccounts(
      tx,
      i.businessId,
      lines.map((l) => l.accountId),
    );
    assertCredit(c, account, i.totalMinor, b.acceptLimit);
  } else {
    const listed = await tx
      .select({ orderId: invoiceBills.orderId })
      .from(invoiceBills)
      .where(eq(invoiceBills.invoiceId, id));
    const bills = await listBills(
      tx,
      i.businessId,
      customerId,
      listed.map((x) => x.orderId),
    );
    const now = sumOf(bills);
    if (now.netMinor !== i.netMinor || now.taxMinor !== i.taxMinor)
      throw conflict(
        'One of these bills changed since (a refund): open the draft and save it again',
        'INVOICE_CHANGED',
      );
    await clearParts(tx, id);
    await writeParts(tx, c, id, customerId, { lines: [], bills }, true);
  }
  const { howToPay } = await settingsOf(tx, i.businessId);
  const { printed, currency } = await printedOf(tx, customer, location, howToPay);
  const number = await takeNumber(tx, c.org, i.businessId, 'invoice');
  await tx
    .update(invoices)
    .set({
      status: 'issued',
      version: i.version + 1,
      customerId,
      number,
      entryDate: b.day,
      dueOn: b.dueOn,
      exemptReason: exempt?.reason ?? null,
      exemptCertificate: exempt?.certificate ?? null,
      printed,
      issuedByUserId: c.sub,
      issuedByName: await nameOf(tx, c.sub),
      issuedAt: new Date(),
    })
    .where(eq(invoices.id, id));
  if (i.kind === 'bills') return;
  const code = await ledger.accountsByCode(tx, i.businessId);
  await ledger.postInTx(
    tx,
    invoiceEntry({
      orgId: c.org,
      businessId: i.businessId,
      locationId: location.id,
      entryDate: b.day,
      currency,
      id,
      number: invoiceNo(number),
      owedAccountId: code('1050'),
      taxAccountId: code('2100'),
      lines: lines.map((l) => ({
        revenueAccountId: l.accountId,
        netMinor: l.netMinor,
        taxMinor: l.taxMinor,
      })),
    }),
  );
}

/** Takes back an invoice for bills: its number stays used, its bills can go on another. */
export async function withdrawInvoice(tx: Tx, c: AccessClaims, id: string, reason: string) {
  const { invoice: i } = await holdInvoice(tx, c, id);
  if (i.kind !== 'bills')
    throw conflict('A typed invoice is in the books: make a credit note instead', 'NOT_A_DOCUMENT');
  if (i.status === 'withdrawn' && i.closedReason === reason) return;
  if (i.status === 'withdrawn')
    throw conflict(`${i.closedByName} withdrew it already`, 'ALREADY_WITHDRAWN');
  if (i.status !== 'issued') throw conflict('It is not issued: throw the draft away', 'NOT_ISSUED');
  await tx
    .update(invoices)
    .set({
      status: 'withdrawn',
      closedAt: new Date(),
      closedByName: await nameOf(tx, c.sub),
      closedReason: reason,
    })
    .where(eq(invoices.id, id));
  await tx.update(invoiceBills).set({ live: false }).where(eq(invoiceBills.invoiceId, id));
}

export interface CreditedLine {
  qtyMilli: number;
  netMinor: number;
  taxMinor: number;
}
/** What was given back of each line of an invoice, with the credit notes up to a number when one is given. */
export async function creditedOf(tx: Tx, invoiceId: string, upTo?: number) {
  const rows = await tx
    .select({
      lineId: creditNoteLines.invoiceLineId,
      qty: sql<string>`sum(${creditNoteLines.qtyMilli})`,
      net: sql<string>`sum(${creditNoteLines.netMinor})`,
      tax: sql<string>`sum(${creditNoteLines.taxMinor})`,
    })
    .from(creditNoteLines)
    .innerJoin(creditNotes, eq(creditNotes.id, creditNoteLines.creditNoteId))
    .where(
      and(
        eq(creditNotes.invoiceId, invoiceId),
        upTo === undefined ? undefined : sql`${creditNotes.number} <= ${upTo}`,
      ),
    )
    .groupBy(creditNoteLines.invoiceLineId);
  return new Map<string, CreditedLine>(
    rows.map((r) => [
      r.lineId,
      { qtyMilli: Number(r.qty), netMinor: Number(r.net), taxMinor: Number(r.tax) },
    ]),
  );
}

/** The same credit note sent twice: true when what was saved is what is asked now. */
async function sameNote(
  tx: Tx,
  note: typeof creditNotes.$inferSelect,
  invoice: InvoiceDb,
  lines: readonly { id: string; qtyMilli: number }[],
  b: NewCreditNote,
) {
  if (note.invoiceId !== invoice.id || note.entryDate !== b.day || note.reason !== b.reason)
    return false;
  // "Everything that is left" left nothing.
  if (b.lines === null) {
    const upTo = await creditedOf(tx, invoice.id, note.number);
    return lines.every((l) => upTo.get(l.id)?.qtyMilli === l.qtyMilli);
  }
  const saved = await tx
    .select()
    .from(creditNoteLines)
    .where(eq(creditNoteLines.creditNoteId, note.id));
  return (
    saved.length === b.lines.length &&
    b.lines.every((l) =>
      saved.some((s) => s.invoiceLineId === l.lineId && s.qtyMilli === l.qtyMilli),
    )
  );
}

/**
 * Gives back all or part of a typed invoice: its number, its entry (the mirror of the sale), and the customer owes less
 * from its day. Never more than the invoice; the last part gives exactly what is left.
 */
export async function giveCredit(
  tx: Tx,
  ledger: LedgerService,
  c: AccessClaims,
  invoiceId: string,
  b: NewCreditNote,
): Promise<{ isNew: boolean }> {
  const { invoice: i, location } = await holdInvoice(tx, c, invoiceId);
  if (i.status === 'draft' || i.status === 'discarded')
    throw conflict('It is not issued: change the draft instead', 'NOT_ISSUED');
  if (i.kind !== 'sale')
    throw conflict(
      'This invoice lists bills: refund the bill at the till, or withdraw the invoice',
      'NOT_A_SALE',
    );
  const lines = await tx
    .select()
    .from(invoiceLines)
    .where(eq(invoiceLines.invoiceId, invoiceId))
    .orderBy(asc(invoiceLines.lineNo));
  const [before] = await tx.select().from(creditNotes).where(eq(creditNotes.id, b.id));
  if (before) {
    if (await sameNote(tx, before, i, lines, b)) return { isNew: false };
    throw conflict(
      `That is ${creditNoteNo(before.number)} already, with something else on it`,
      'CREDIT_NOTE_EXISTS',
    );
  }
  if (b.day < i.entryDate! || b.day > todayAt(location))
    throw new AppError(400, 'BAD_DATE', 'A credit note is dated between the invoice day and today');
  const credited = await creditedOf(tx, invoiceId);
  const before0 = { qtyMilli: 0, netMinor: 0, taxMinor: 0 };
  const left = (l: (typeof lines)[number]) => l.qtyMilli - (credited.get(l.id) ?? before0).qtyMilli;
  const asked =
    b.lines ?? lines.filter((l) => left(l) > 0).map((l) => ({ lineId: l.id, qtyMilli: left(l) }));
  const given = asked.map((a) => {
    const line = lines.find((l) => l.id === a.lineId);
    if (!line) throw new AppError(400, 'UNKNOWN_LINE', 'That line is not on this invoice');
    const was = credited.get(line.id) ?? before0;
    const back = creditOf(
      {
        ...line,
        creditedQtyMilli: was.qtyMilli,
        creditedNetMinor: was.netMinor,
        creditedTaxMinor: was.taxMinor,
      },
      a.qtyMilli,
    );
    if (!back)
      throw conflict(
        `${line.description}: that is more than is left of the line`,
        'MORE_THAN_LINE',
      );
    return { line, qtyMilli: a.qtyMilli, ...back };
  });
  const netMinor = given.reduce((n, g) => n + g.netMinor, 0);
  const taxMinor = given.reduce((n, g) => n + g.taxMinor, 0);
  if (netMinor + taxMinor <= 0)
    throw conflict('There is nothing left to give back', 'NOTHING_LEFT');
  const [biz] = await tx
    .select({ currency: businesses.currency })
    .from(businesses)
    .where(eq(businesses.id, i.businessId));
  const byName = await nameOf(tx, c.sub);
  const number = await takeNumber(tx, c.org, i.businessId, 'credit');
  await tx.insert(creditNotes).values({
    id: b.id,
    orgId: c.org,
    businessId: i.businessId,
    invoiceId,
    number,
    entryDate: b.day,
    reason: b.reason,
    netMinor,
    taxMinor,
    totalMinor: netMinor + taxMinor,
    lineCount: given.length,
    byUserId: c.sub,
    byName,
  });
  await tx.insert(creditNoteLines).values(
    given.map((g) => ({
      creditNoteId: b.id,
      invoiceLineId: g.line.id,
      orgId: c.org,
      qtyMilli: g.qtyMilli,
      netMinor: g.netMinor,
      taxMinor: g.taxMinor,
    })),
  );
  const code = await ledger.accountsByCode(tx, i.businessId);
  await ledger.postInTx(
    tx,
    creditNoteEntry({
      orgId: c.org,
      businessId: i.businessId,
      locationId: i.locationId,
      entryDate: b.day,
      currency: biz!.currency as CurrencyCode,
      id: b.id,
      number: creditNoteNo(number),
      invoiceNumber: invoiceNo(i.number!),
      owedAccountId: code('1050'),
      taxAccountId: code('2100'),
      lines: given.map((g) => ({
        revenueAccountId: g.line.accountId,
        netMinor: g.netMinor,
        taxMinor: g.taxMinor,
      })),
    }),
  );
  return { isNew: true };
}

/** The names of accounts, also of one archived since. */
export async function accountNames(tx: Tx, ids: readonly string[]) {
  if (ids.length === 0) return new Map<string, string>();
  const rows = await tx
    .select({ id: accounts.id, code: accounts.code, name: accounts.name })
    .from(accounts)
    .where(inArray(accounts.id, [...ids]));
  return new Map(rows.map((r) => [r.id, `${r.code} ${r.name}`]));
}
