import { schema } from '@tably/db/pg';
import {
  creditNoteNo,
  daysLate,
  DELETED_CUSTOMER,
  inInvoiceFilter,
  invoiceNo,
  invoiceState,
  journalRef,
  paymentsOn,
  quotationNo,
  tradingDay,
  type Invoice,
  type InvoiceFilter,
  type InvoiceList,
  type InvoiceOptions,
  type InvoiceRow,
  type InvoiceTax,
} from '@tably/domain';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { AccessClaims } from '../auth/claims';
import {
  businessDay,
  idsOf,
  keptCustomers,
  keptId,
  loadAccounts,
  type Account,
} from '../customers/accounts';
import { exemptionOf } from '../customers/merge';
import type { Tx } from '../db';
import { namedAccount } from '../finance/payables';
import type { placesOf } from '../routes/reports';
import { nextInvoiceNo, salesAccounts, settingsOf } from './settings';
import { accountNames, changedRates, creditedOf, reachInvoice, type InvoiceDb } from './write';

/** Invoices as HQ shows them. What is still owed is worked out: payments go to the oldest due first. */

const {
  businesses,
  creditNoteLines,
  creditNotes,
  customers,
  guestCreditEntries,
  invoiceBills,
  invoiceLines,
  invoiceMails,
  invoices,
  journalEntries,
  quotations,
  taxCategories,
} = schema;

const iso = (d: Date) => d.toISOString();
const sum = <T>(list: readonly T[], of: (x: T) => number) => list.reduce((n, x) => n + of(x), 0);

/** What is left of an invoice: its own, or that of the bills it lists. */
function leftOf(i: Pick<InvoiceDb, 'id' | 'kind'>, billIds: readonly string[], a?: Account) {
  const ids = i.kind === 'sale' ? [i.id] : billIds;
  return sum(
    (a?.bills ?? []).filter((b) => ids.includes(b.orderId)),
    (b) => b.leftMinor,
  );
}

async function entriesFor(tx: Tx, c: AccessClaims, businessId: string, ids: readonly string[]) {
  // The books are for whoever sees those of the whole business.
  if (!c.perms.includes('finance:view') || c.lid || (c.bid && c.bid !== businessId))
    return new Map<string, { id: string; ref: string }>();
  const rows = await tx
    .select({ id: journalEntries.id, no: journalEntries.entryNo, of: journalEntries.sourceId })
    .from(journalEntries)
    .where(
      and(
        eq(journalEntries.businessId, businessId),
        inArray(journalEntries.sourceType, ['invoice', 'credit_note']),
        inArray(journalEntries.sourceId, [...ids]),
      ),
    );
  return new Map(rows.map((r) => [r.of!, { id: r.id, ref: journalRef(r.no ?? 0) }]));
}

/** Tax per rate, highest first; an exempt customer has none. */
export function taxesOf(parts: readonly InvoiceTax[]): InvoiceTax[] {
  const out = new Map<string, InvoiceTax>();
  for (const p of parts) {
    if (p.ratePpm === 0) continue;
    const key = `${p.name ?? ''}|${p.ratePpm}`;
    const row = out.get(key) ?? { ...p, netMinor: 0, taxMinor: 0 };
    row.netMinor += p.netMinor;
    row.taxMinor += p.taxMinor;
    out.set(key, row);
  }
  return [...out.values()].sort((a, b) => b.ratePpm - a.ratePpm);
}

export async function loadInvoice(
  tx: Tx,
  c: AccessClaims,
  id: string,
  emailConfigured: boolean,
): Promise<Invoice> {
  const { invoice: i, location } = await reachInvoice(tx, c, id);
  const today = tradingDay(new Date(), location.timezone, location.dayRolloverHour);
  const customerId = await keptId(tx, i.customerId);
  const [customer] = await tx.select().from(customers).where(eq(customers.id, customerId));
  const erased = customer!.erasedAt !== null;
  const account = (await loadAccounts(tx, i.businessId, [customerId])).get(customerId);
  const lines = await tx
    .select()
    .from(invoiceLines)
    .where(eq(invoiceLines.invoiceId, id))
    .orderBy(asc(invoiceLines.lineNo));
  const names = await accountNames(tx, [...new Set(lines.map((l) => l.accountId))]);
  const bills = await tx
    .select()
    .from(invoiceBills)
    .where(eq(invoiceBills.invoiceId, id))
    .orderBy(asc(invoiceBills.day), asc(invoiceBills.orderNumber));
  const notes = await tx
    .select()
    .from(creditNotes)
    .where(eq(creditNotes.invoiceId, id))
    .orderBy(asc(creditNotes.number));
  const noteLines = notes.length
    ? await tx
        .select()
        .from(creditNoteLines)
        .where(
          inArray(
            creditNoteLines.creditNoteId,
            notes.map((n) => n.id),
          ),
        )
    : [];
  const credited = await creditedOf(tx, id);
  const entries = await entriesFor(tx, c, i.businessId, [id, ...notes.map((n) => n.id)]);
  const mails = await tx
    .select()
    .from(invoiceMails)
    .where(eq(invoiceMails.invoiceId, id))
    .orderBy(desc(invoiceMails.createdAt), desc(invoiceMails.id));
  const issued = i.status === 'issued';
  const creditedMinor = sum(notes, (n) => n.totalMinor);
  const leftMinor = issued
    ? leftOf(
        i,
        bills.map((b) => b.orderId),
        account,
      )
    : null;
  const paid =
    issued && i.kind === 'sale' && account
      ? paymentsOn(
          account.bills,
          (
            await tx
              .select()
              .from(guestCreditEntries)
              .where(
                and(
                  inArray(guestCreditEntries.customerId, await idsOf(tx, customerId)),
                  isNull(guestCreditEntries.undoneAt),
                ),
              )
              .orderBy(
                asc(guestCreditEntries.entryDate),
                asc(guestCreditEntries.createdAt),
                asc(guestCreditEntries.id),
              )
          ).map((e) => ({
            day: e.entryDate,
            method: e.method as string | null,
            byName: e.byName,
            amountMinor: e.kind === 'payout' ? 0 - e.amountMinor : e.amountMinor,
          })),
          id,
        )
      : [];
  const settings = await settingsOf(tx, i.businessId);
  const [from] = i.quotationId
    ? await tx.select().from(quotations).where(eq(quotations.id, i.quotationId))
    : [];
  return {
    id,
    kind: i.kind,
    status: i.status,
    state: invoiceState({ ...i, creditedMinor, leftMinor: leftMinor ?? 0 }, today),
    number: i.number === null ? null : invoiceNo(i.number),
    day: i.entryDate,
    dueOn: i.dueOn,
    daysLate: leftMinor && i.dueOn ? daysLate(i.dueOn, today) : 0,
    netMinor: i.netMinor,
    taxMinor: i.taxMinor,
    totalMinor: i.totalMinor,
    creditedMinor,
    leftMinor,
    businessId: i.businessId,
    version: i.version,
    today,
    customer: erased
      ? { id: null, name: DELETED_CUSTOMER, email: null }
      : { id: customerId, name: customer!.name, email: customer!.email },
    location: { id: location.id, name: location.name },
    theirOrderNo: i.theirOrderNo,
    dueDays: i.dueDays,
    note: i.note,
    noTax: i.noTax,
    exempt: i.exemptReason
      ? { reason: i.exemptReason, certificate: i.exemptCertificate! }
      : i.noTax && !erased && i.status === 'draft'
        ? exemptionOf(customer!)
        : null,
    printed: i.printed,
    taxes: i.noTax
      ? []
      : taxesOf([
          ...lines.map((l) => ({
            name: l.taxName,
            ratePpm: l.taxRatePpm,
            netMinor: l.netMinor,
            taxMinor: l.taxMinor,
          })),
          ...bills.flatMap((b) => b.taxes.map((t) => ({ name: null, ...t }))),
        ]),
    lines: lines.map((l) => {
      const back = credited.get(l.id);
      return {
        id: l.id,
        description: l.description,
        accountId: l.accountId,
        accountName: names.get(l.accountId) ?? '',
        qtyMilli: l.qtyMilli,
        unitPriceMinor: l.unitPriceMinor,
        discountPpm: l.discountPpm,
        discountMinor: l.discountMinor,
        taxCategoryId: l.taxCategoryId,
        taxName: l.taxName,
        taxRatePpm: l.taxRatePpm,
        netMinor: l.netMinor,
        taxMinor: l.taxMinor,
        totalMinor: l.totalMinor,
        creditedQtyMilli: back?.qtyMilli ?? 0,
        creditedNetMinor: back?.netMinor ?? 0,
        creditedTaxMinor: back?.taxMinor ?? 0,
      };
    }),
    bills: bills.map((b) => ({
      orderId: b.orderId,
      orderNumber: b.orderNumber,
      day: b.day,
      locationName: b.locationName,
      dueOn: b.dueOn,
      netMinor: b.netMinor,
      taxMinor: b.taxMinor,
      totalMinor: b.totalMinor,
      leftMinor: account?.bills.find((x) => x.orderId === b.orderId)?.leftMinor ?? 0,
    })),
    creditNotes: notes.map((n) => ({
      id: n.id,
      number: creditNoteNo(n.number),
      day: n.entryDate,
      reason: n.reason,
      netMinor: n.netMinor,
      taxMinor: n.taxMinor,
      totalMinor: n.totalMinor,
      lines: lines.flatMap((l) =>
        noteLines
          .filter((x) => x.creditNoteId === n.id && x.invoiceLineId === l.id)
          .map((x) => ({
            lineId: l.id,
            description: l.description,
            qtyMilli: x.qtyMilli,
            netMinor: x.netMinor,
            taxMinor: x.taxMinor,
          })),
      ),
      byName: n.byName,
      at: iso(n.createdAt),
      entry: entries.get(n.id) ?? null,
    })),
    paidMinor: sum(paid, (p) => p.amountMinor),
    payments: paid,
    entry: entries.get(id) ?? null,
    createdBy: { byName: i.createdByName, at: iso(i.createdAt) },
    updatedByName: i.updatedByName,
    issued: i.issuedAt ? { byName: i.issuedByName!, at: iso(i.issuedAt) } : null,
    closed: i.closedAt
      ? { byName: i.closedByName!, at: iso(i.closedAt), reason: i.closedReason }
      : null,
    mails: mails.map((m) => {
      const note = notes.find((n) => n.id === m.creditNoteId);
      return {
        id: m.id,
        creditNote: note ? creditNoteNo(note.number) : null,
        to: m.toAddress,
        byName: m.byName,
        at: iso(m.createdAt),
        status: m.status,
      };
    }),
    emailConfigured,
    account: account
      ? {
          owedMinor: account.owedMinor,
          limitMinor: account.limitMinor,
          dueDays: account.dueDays,
          onHold: account.hold !== null,
        }
      : null,
    nextNumber: invoiceNo(nextInvoiceNo(settings)),
    quotation: from ? { id: from.id, number: quotationNo(from.number!) } : null,
    changedRates: i.status === 'draft' && !i.noTax ? await changedRates(tx, lines) : [],
    owedOn: await namedAccount(tx, i.businessId, '1050'),
    taxOn: await namedAccount(tx, i.businessId, '2100'),
  };
}

type Places = Awaited<ReturnType<typeof placesOf>>;

/** Drafts, and what was issued on these days, at the locations the reader may see; the tiles are of all of them. */
export async function loadInvoices(
  tx: Tx,
  businessId: string,
  places: Places,
  q: { from: string; to: string; filter: InvoiceFilter; customerId?: string | undefined },
): Promise<InvoiceList> {
  const today = await businessDay(tx, businessId);
  const month = today.slice(0, 7);
  const found = await tx
    .select()
    .from(invoices)
    .where(
      and(
        eq(invoices.businessId, businessId),
        inArray(
          invoices.locationId,
          places.map((p) => p.id),
        ),
        inArray(invoices.status, ['draft', 'issued', 'withdrawn']),
      ),
    )
    .orderBy(desc(invoices.number), desc(invoices.createdAt));
  const ids = found.map((i) => i.id);
  const people = await keptCustomers(tx, [...new Set(found.map((i) => i.customerId))]);
  const erased = new Set(
    people.size
      ? (
          await tx
            .select({ id: customers.id })
            .from(customers)
            .where(
              and(
                inArray(
                  customers.id,
                  [...people.values()].map((p) => p.id),
                ),
                sql`${customers.erasedAt} is not null`,
              ),
            )
        ).map((r) => r.id)
      : [],
  );
  const accounts = await loadAccounts(tx, businessId, [
    ...new Set([...people.values()].map((p) => p.id)),
  ]);
  const byInvoice = async (table: 'credit_notes' | 'invoice_lines' | 'invoice_bills') =>
    ids.length === 0
      ? []
      : (
          await tx.execute<{ id: string; n: string; what: string | null; minor: string | null }>(
            table === 'credit_notes'
              ? sql`select invoice_id as id, count(*) as n, null as what, sum(total_minor) as minor
                  from credit_notes where business_id = ${businessId} group by 1`
              : table === 'invoice_lines'
                ? sql`select l.invoice_id as id, count(*) as n, (array_agg(l.description order by l.line_no))[1] as what, null as minor
                    from invoice_lines l join invoices i on i.id = l.invoice_id where i.business_id = ${businessId} group by 1`
                : sql`select b.invoice_id as id, count(*) as n, string_agg(b.order_id::text, ',') as what, null as minor
                    from invoice_bills b join invoices i on i.id = b.invoice_id where i.business_id = ${businessId} group by 1`,
          )
        ).rows;
  const [notes, lines, bills] = [
    new Map((await byInvoice('credit_notes')).map((r) => [r.id, Number(r.minor)])),
    new Map((await byInvoice('invoice_lines')).map((r) => [r.id, r])),
    new Map((await byInvoice('invoice_bills')).map((r) => [r.id, r])),
  ];
  const placeName = new Map(places.map((p) => [p.id, p.name]));
  const all = found.map((i): InvoiceRow & { kept: string } => {
    const who = people.get(i.customerId)!;
    const creditedMinor = notes.get(i.id) ?? 0;
    const listed = bills.get(i.id);
    const leftMinor =
      i.status === 'issued'
        ? leftOf(i, listed?.what?.split(',') ?? [], accounts.get(who.id))
        : null;
    const first = lines.get(i.id);
    const more = Number(first?.n ?? 1) - 1;
    return {
      kept: who.id,
      id: i.id,
      kind: i.kind,
      status: i.status,
      state: invoiceState({ ...i, creditedMinor, leftMinor: leftMinor ?? 0 }, today),
      number: i.number === null ? null : invoiceNo(i.number),
      day: i.entryDate,
      dueOn: i.dueOn,
      daysLate: leftMinor && i.dueOn ? daysLate(i.dueOn, today) : 0,
      netMinor: i.netMinor,
      taxMinor: i.taxMinor,
      totalMinor: i.totalMinor,
      creditedMinor,
      leftMinor,
      customerId: erased.has(who.id) ? null : who.id,
      customerName: i.printed?.customer.name ?? who.name,
      locationName: placeName.get(i.locationId) ?? '',
      about: listed
        ? `${listed.n} ${Number(listed.n) === 1 ? 'bill' : 'bills'} from the till`
        : `${first?.what ?? ''}${more > 0 ? ` and ${more} more` : ''}`,
      bills: Number(listed?.n ?? 0),
    };
  });
  const sales = all.filter((r) => r.kind === 'sale' && r.status === 'issued');
  const late = sales.filter((r) => r.state === 'late');
  const invoicedMinor = sum(
    sales.filter((r) => r.day!.startsWith(month)),
    (r) => r.totalMinor,
  );
  const [back] = (
    await tx.execute<{ minor: string }>(sql`
      select coalesce(sum(n.total_minor), 0) as minor from credit_notes n join invoices i on i.id = n.invoice_id
      where n.business_id = ${businessId} and to_char(n.entry_date, 'YYYY-MM') = ${month}
        and i.location_id in (${sql.join(
          places.map((p) => sql`${p.id}::uuid`),
          sql`, `,
        )})`)
  ).rows;
  const customerId = q.customerId ? await keptId(tx, q.customerId) : null;
  return {
    businessId,
    from: q.from,
    to: q.to,
    today,
    tiles: {
      toPayMinor: sum(sales, (r) => r.leftMinor ?? 0),
      toPay: sales.filter((r) => (r.leftMinor ?? 0) > 0).length,
      lateMinor: sum(late, (r) => r.leftMinor ?? 0),
      late: late.length,
      mostDaysLate: Math.max(0, ...late.map((r) => r.daysLate)),
      invoicedMinor,
      afterCreditNotesMinor: invoicedMinor - Number(back!.minor),
      drafts: all.filter((r) => r.status === 'draft').length,
    },
    rows: all
      .filter(
        (r) =>
          (r.day === null || (r.day >= q.from && r.day <= q.to)) &&
          inInvoiceFilter(r.state, q.filter) &&
          (customerId === null || r.kept === customerId),
      )
      .map(({ kept: _, ...r }) => r)
      .sort((a, b) => Number(b.day === null) - Number(a.day === null)),
  };
}

/** What the form needs: customers with an account, venues, accounts of sales, rates. */
export async function loadInvoiceOptions(
  tx: Tx,
  businessId: string,
  places: Places,
): Promise<InvoiceOptions> {
  const settings = await settingsOf(tx, businessId);
  const accounts = await loadAccounts(tx, businessId);
  const people = await tx
    .select()
    .from(customers)
    .where(and(eq(customers.businessId, businessId), isNull(customers.erasedAt)))
    .orderBy(asc(customers.name), asc(customers.id));
  const sells = await salesAccounts(tx, businessId);
  const [biz] = await tx
    .select({ taxCategoryId: businesses.defaultTaxCategoryId })
    .from(businesses)
    .where(eq(businesses.id, businessId));
  return {
    businessId,
    today: await businessDay(tx, businessId),
    nextNumber: invoiceNo(nextInvoiceNo(settings)),
    customers: people.flatMap((c) => {
      const a = accounts.get(c.id);
      return a
        ? [
            {
              id: c.id,
              name: c.name,
              owedMinor: a.owedMinor,
              limitMinor: a.limitMinor,
              dueDays: a.dueDays,
              onHold: a.hold !== null,
              exempt: exemptionOf(c),
            },
          ]
        : [];
    }),
    venues: places.filter((p) => p.kind === 'venue').map((p) => ({ id: p.id, name: p.name })),
    accounts: sells,
    accountId: sells.some((a) => a.id === settings.accountId) ? settings.accountId : null,
    dueDays: settings.dueDays,
    taxes: await tx
      .select({ id: taxCategories.id, name: taxCategories.name, ratePpm: taxCategories.ratePpm })
      .from(taxCategories)
      .where(and(eq(taxCategories.businessId, businessId), eq(taxCategories.isActive, true)))
      .orderBy(asc(taxCategories.name)),
    taxCategoryId: biz?.taxCategoryId ?? null,
    owedOn: await namedAccount(tx, businessId, '1050'),
    taxOn: await namedAccount(tx, businessId, '2100'),
  };
}
