import { schema } from '@tably/db/pg';
import {
  addDays,
  DELETED_CUSTOMER,
  invoiceNo,
  QUOTATION_PATH,
  quotationNo,
  quotationState,
  type PublicQuotation,
  type Quotation,
  type QuotationFilter,
  type QuotationList,
  type QuotationOptions,
} from '@tably/domain';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { AccessClaims } from '../auth/claims';
import { businessDay, keptId, loadAccounts } from '../customers/accounts';
import { exemptionOf } from '../customers/merge';
import type { Tx } from '../db';
import { loadInvoiceOptions, taxesOf } from '../invoices/view';
import { accountNames } from '../invoices/write';
import { settingsOf } from '../invoices/settings';
import type { placesOf } from '../routes/reports';
import {
  answersOf,
  quotationToken,
  quotationTokenHash,
  reachQuotation,
  versionsOf,
  type VersionDb,
} from './write';

const {
  customers,
  invoices,
  quotationAnswers,
  quotationLines,
  quotationMails,
  quotationVersions,
  quotations,
} = schema;
const iso = (d: Date) => d.toISOString();

export interface LinkKeys {
  /** `STATUS_LINK_KEYS`, newest first: the link is worked out from the one that made it, while it is listed. */
  keys: readonly string[];
  /** Where the storefront lives. */
  site: string;
}

function linkOf(v: VersionDb, { keys, site }: LinkKeys): string | null {
  for (const key of keys) {
    const token = quotationToken(key, v.id);
    if (quotationTokenHash(token) === v.tokenHash)
      return `${site.replace(/\/$/, '')}/${QUOTATION_PATH}/${token}`;
  }
  return null;
}

export async function loadQuotation(
  tx: Tx,
  c: AccessClaims,
  id: string,
  links: LinkKeys,
  emailConfigured: boolean,
): Promise<Quotation> {
  const { quotation: q, location } = await reachQuotation(tx, c, id);
  const today = await businessDay(tx, q.businessId);
  const customerId = await keptId(tx, q.customerId);
  const [customer] = await tx.select().from(customers).where(eq(customers.id, customerId));
  const erased = customer!.erasedAt !== null;
  const versions = await versionsOf(tx, id);
  const versionIds = versions.map((v) => v.id);
  const lines = await tx
    .select()
    .from(quotationLines)
    .where(inArray(quotationLines.versionId, versionIds))
    .orderBy(asc(quotationLines.lineNo));
  const names = await accountNames(tx, [...new Set(lines.map((l) => l.accountId))]);
  const answers = await answersOf(tx, id);
  const mails = await tx
    .select()
    .from(quotationMails)
    .where(inArray(quotationMails.versionId, versionIds))
    .orderBy(desc(quotationMails.createdAt), desc(quotationMails.id));
  const [invoice] = await tx.select().from(invoices).where(eq(invoices.quotationId, id));
  const last = versions.find((v) => v.sentAt);
  const answerTo = (v?: VersionDb) => answers.find((a) => a.versionId === v?.id);
  return {
    id,
    businessId: q.businessId,
    number: q.number === null ? null : quotationNo(q.number),
    nextNumber: quotationNo(((await settingsOf(tx, q.businessId)).lastQuotationNo ?? 0) + 1),
    status: q.status,
    state: quotationState(
      { status: q.status, lastDay: last?.lastDay ?? null, answer: answerTo(last)?.answer ?? null },
      today,
    ),
    revision: q.revision,
    today,
    customer: erased
      ? { id: null, name: DELETED_CUSTOMER, email: null, hasAccount: false }
      : {
          id: customerId,
          name: customer!.name,
          email: customer!.email,
          hasAccount: (await loadAccounts(tx, q.businessId, [customerId])).has(customerId),
        },
    location: { id: location.id, name: location.name },
    versions: versions.map((v) => {
      const mine = lines.filter((l) => l.versionId === v.id);
      const a = answerTo(v);
      return {
        id: v.id,
        no: v.versionNo,
        title: v.title,
        note: v.note,
        noTax: v.noTax,
        exempt: v.exemptReason
          ? { reason: v.exemptReason, certificate: v.exemptCertificate! }
          : v.noTax && !v.sentAt && !erased
            ? exemptionOf(customer!)
            : null,
        netMinor: v.netMinor,
        taxMinor: v.taxMinor,
        totalMinor: v.totalMinor,
        taxes: v.noTax ? [] : taxesOf(mine.map(taxPart)),
        lines: mine.map((l) => ({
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
        })),
        lastDay: v.lastDay,
        sent: v.sentAt ? { byName: v.sentByName!, at: iso(v.sentAt) } : null,
        // Earlier links only say that there is a newer one, and a withdrawn one opens nothing.
        link: q.status === 'sent' && v === last && !erased ? linkOf(v, links) : null,
        printed: v.printed,
        answer: a
          ? {
              answer: a.answer,
              name: a.name,
              reason: a.reason,
              at: iso(a.createdAt),
              recordedBy: a.recordedByName,
            }
          : null,
      };
    }),
    invoice: invoice
      ? {
          id: invoice.id,
          number: invoice.number === null ? null : invoiceNo(invoice.number),
          status: invoice.status,
        }
      : null,
    created: { byName: q.createdByName, at: iso(q.createdAt) },
    updatedByName: q.updatedByName,
    closed: q.closedAt
      ? { byName: q.closedByName!, at: iso(q.closedAt), reason: q.closedReason }
      : null,
    mails: mails.map((m) => ({
      id: m.id,
      version: versions.find((v) => v.id === m.versionId)!.versionNo,
      to: m.toAddress,
      byName: m.byName,
      at: iso(m.createdAt),
      status: m.status,
    })),
    emailConfigured,
  };
}

const taxPart = (l: typeof quotationLines.$inferSelect) => ({
  name: l.taxName,
  ratePpm: l.taxRatePpm,
  netMinor: l.netMinor,
  taxMinor: l.taxMinor,
});

/** Quotations at the locations the reader may see, newest first; the tiles are of all of them. */
export async function loadQuotations(
  tx: Tx,
  businessId: string,
  places: Awaited<ReturnType<typeof placesOf>>,
  query: { filter: QuotationFilter; customerId?: string | undefined },
): Promise<QuotationList> {
  const today = await businessDay(tx, businessId);
  const placeIds = places.map((p) => p.id);
  const here = and(eq(quotations.businessId, businessId), inArray(quotations.locationId, placeIds));
  const found = await tx
    .select({ q: quotations, invoiceStatus: invoices.status })
    .from(quotations)
    .leftJoin(invoices, eq(invoices.quotationId, quotations.id))
    .where(and(here, inArray(quotations.status, ['draft', 'sent', 'withdrawn'])))
    .orderBy(desc(quotations.createdAt), desc(quotations.id));
  const versions = await tx
    .select({ v: quotationVersions })
    .from(quotationVersions)
    .innerJoin(quotations, eq(quotations.id, quotationVersions.quotationId))
    .where(here)
    .orderBy(asc(quotationVersions.versionNo));
  const answers = new Map(
    (
      await tx
        .select({ a: quotationAnswers })
        .from(quotationAnswers)
        .innerJoin(quotations, eq(quotations.id, quotationAnswers.quotationId))
        .where(here)
    ).map(({ a }) => [a.versionId, a]),
  );
  const people = new Map(
    (await tx.select().from(customers).where(eq(customers.businessId, businessId))).map((c) => [
      c.id,
      c,
    ]),
  );
  const byQuotation = new Map<string, VersionDb[]>();
  for (const { v } of versions)
    byQuotation.set(v.quotationId, [...(byQuotation.get(v.quotationId) ?? []), v]);
  const all = found.map(({ q, invoiceStatus }) => {
    const was = people.get(q.customerId)!;
    const who = (was.mergedIntoId && people.get(was.mergedIntoId)) || was;
    const mine = byQuotation.get(q.id)!;
    const newest = mine.at(-1)!;
    const shown = mine.findLast((v) => v.sentAt) ?? newest;
    const answer = answers.get(shown.id);
    return {
      invoiceStatus,
      row: {
        id: q.id,
        number: q.number === null ? null : quotationNo(q.number),
        state: quotationState(
          { status: q.status, lastDay: shown.lastDay, answer: answer?.answer ?? null },
          today,
        ),
        customerId: who.erasedAt ? null : who.id,
        customerName: who.erasedAt ? DELETED_CUSTOMER : (shown.printed?.customer.name ?? who.name),
        title: shown.title,
        version: shown.versionNo,
        hasChange: shown !== newest,
        sentAt: shown.sentAt ? iso(shown.sentAt) : null,
        locationId: q.locationId,
        lastDay: shown.lastDay,
        totalMinor: shown.totalMinor,
        answerReason: answer?.reason ?? null,
      },
    };
  });
  const sum = (list: readonly (typeof all)[number][]) =>
    list.reduce((n, x) => n + x.row.totalMinor, 0);
  const waiting = all.filter((x) => x.row.state === 'waiting');
  const toInvoice = all.filter((x) => x.row.state === 'accepted' && x.invoiceStatus === 'draft');
  const ending = waiting
    .filter((x) => x.row.lastDay! <= addDays(today, 6))
    .sort((a, b) => a.row.lastDay!.localeCompare(b.row.lastDay!));
  const customerId = query.customerId ? await keptId(tx, query.customerId) : null;
  return {
    businessId,
    today,
    tiles: {
      waiting: waiting.length,
      waitingMinor: sum(waiting),
      toInvoice: toInvoice.length,
      toInvoiceMinor: sum(toInvoice),
      ending: ending.length,
      endingFirst: ending[0]?.row.customerName ?? null,
      drafts: all.filter((x) => x.row.state === 'draft').length,
    },
    rows: all
      .map((x) => x.row)
      .filter(
        (r) =>
          (query.filter === 'all' || r.state === query.filter) &&
          (customerId === null || r.customerId === customerId),
      ),
  };
}

/** What the form needs: every customer, as a quotation often goes to somebody new. */
export async function loadQuotationOptions(
  tx: Tx,
  businessId: string,
  places: Awaited<ReturnType<typeof placesOf>>,
): Promise<QuotationOptions> {
  const { today, venues, accounts, accountId, taxes, taxCategoryId } = await loadInvoiceOptions(
    tx,
    businessId,
    places,
  );
  const people = await tx
    .select()
    .from(customers)
    .where(
      and(
        eq(customers.businessId, businessId),
        isNull(customers.erasedAt),
        isNull(customers.membershipId),
      ),
    )
    .orderBy(asc(customers.name), asc(customers.id));
  return {
    businessId,
    today,
    customers: people.map((p) => ({ id: p.id, name: p.name, exempt: exemptionOf(p) })),
    venues,
    accounts,
    accountId,
    taxes,
    taxCategoryId,
  };
}

/** What whoever holds the link sees of this version, built field by field. Null: nothing to show any more. */
export async function publicQuotation(
  tx: Tx,
  quotationId: string,
  versionId: string,
): Promise<PublicQuotation | null> {
  const [q] = await tx.select().from(quotations).where(eq(quotations.id, quotationId));
  const versions = await versionsOf(tx, quotationId);
  const v = versions.find((x) => x.id === versionId);
  if (!q || q.status !== 'sent' || !v?.sentAt || !v.printed) return null;
  const number = quotationNo(q.number!);
  if (versions.find((x) => x.sentAt) !== v)
    return { state: 'replaced', seller: v.printed.seller.name, number };
  const answer = (await answersOf(tx, quotationId)).find((a) => a.versionId === v.id);
  const lines = await tx
    .select()
    .from(quotationLines)
    .where(eq(quotationLines.versionId, v.id))
    .orderBy(asc(quotationLines.lineNo));
  const state = quotationState(
    { status: q.status, lastDay: v.lastDay, answer: answer?.answer ?? null },
    await businessDay(tx, q.businessId),
  ) as 'waiting' | 'accepted' | 'declined' | 'ended';
  return {
    state,
    seller: v.printed.seller.name,
    address: v.printed.seller.address,
    customer: v.printed.customer.name,
    number,
    title: v.title,
    note: v.note,
    lastDay: v.lastDay!,
    lines: lines.map((l) => ({
      description: l.description,
      qtyMilli: l.qtyMilli,
      unitPriceMinor: l.unitPriceMinor,
      discountMinor: l.discountMinor,
      netMinor: l.netMinor,
      taxed: l.taxMinor > 0,
    })),
    netMinor: v.netMinor,
    taxes: (v.noTax ? [] : taxesOf(lines.map(taxPart))).map((t) => ({
      name: t.name,
      ratePpm: t.ratePpm,
      taxMinor: t.taxMinor,
    })),
    totalMinor: v.totalMinor,
    answeredBy: answer?.name ?? null,
  };
}
