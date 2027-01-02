import { schema } from '@tably/db/pg';
import {
  creditHold,
  mergeDetails,
  settleCredit,
  type CustomerMergePreview,
  type MergeSide,
} from '@tably/domain';
import { eq, inArray } from 'drizzle-orm';
import { sha256 } from '../auth/crypto';
import { conflict } from '../authz';
import type { Tx } from '../db';
import {
  businessDay,
  creditSettings,
  loadAccounts,
  lockAccount,
  lockCustomers,
  summaryOf,
  type Account,
} from './accounts';

const { customerMerges, customers, guestAccounts } = schema;

export type CustomerDb = typeof customers.$inferSelect;
export type Visits = { visits: number; spentMinor: number; lastVisitOn: string } | undefined;
type VisitsOf = (id: string) => Promise<Visits>;

/** Why a customer pays no sales tax, or null. */
export const exemptionOf = (c: CustomerDb) =>
  c.exemptReason && c.exemptCertificate
    ? { reason: c.exemptReason, certificate: c.exemptCertificate }
    : null;
/** For invoices, all gone: they were merged or deleted. */
export const NO_INVOICE_DETAILS = {
  billingAddress: null,
  taxNumber: null,
  exemptReason: null,
  exemptCertificate: null,
  exemptByName: null,
  exemptAt: null,
} as const;

const sideOf = (c: CustomerDb, seen: Visits, account: Account | undefined): MergeSide => ({
  name: c.name,
  isCompany: c.isCompany,
  phone: c.phone,
  email: c.email,
  note: c.note,
  billingAddress: c.billingAddress,
  taxNumber: c.taxNumber,
  exempt: exemptionOf(c),
  since: c.consentOn,
  offersOkOn: c.offersOkOn,
  visits: seen?.visits ?? 0,
  spentMinor: seen?.spentMinor ?? 0,
  lastVisitOn: seen?.lastVisitOn ?? null,
  credit: account ? summaryOf(account) : null,
});

/**
 * One account out of two: the kept customer's limit and terms (the other's when they have none), all bills and payments
 * together. On hold when either was put on hold: merging never lifts one.
 */
async function joined(tx: Tx, businessId: string, a: Account | undefined, b: Account | undefined) {
  const terms = a ?? b;
  if (!terms) return null;
  const { holdDays } = await creditSettings(tx, businessId);
  const { owedMinor, bills } = settleCredit(
    [...(a?.bills ?? []), ...(b?.bills ?? [])],
    (a?.paidMinor ?? 0) + (b?.paidMinor ?? 0),
  );
  const oldestDueOn = bills.find((x) => x.leftMinor > 0)?.dueOn ?? null;
  return {
    owedMinor,
    limitMinor: terms.limitMinor,
    dueDays: terms.dueDays,
    overLimit: owedMinor > terms.limitMinor,
    oldestDueOn,
    hold: creditHold({
      heldByHand: !!(a?.held ?? b?.held),
      oldestDueOn,
      holdDays,
      today: await businessDay(tx, businessId),
    }),
  };
}

/** What merging `other` into `keep` would do. */
export async function previewMerge(
  tx: Tx,
  keep: CustomerDb,
  other: CustomerDb,
  visitsOf: VisitsOf,
): Promise<CustomerMergePreview> {
  const accounts = await loadAccounts(tx, keep.businessId, [keep.id, other.id]);
  const [a, b] = [accounts.get(keep.id), accounts.get(other.id)];
  const kept = sideOf(keep, await visitsOf(keep.id), a);
  const copy = sideOf(other, await visitsOf(other.id), b);
  const { details, dropped } = mergeDetails(kept, copy);
  const last = [kept.lastVisitOn, copy.lastVisitOn].flatMap((d) => d ?? []).sort();
  const shown = {
    keepId: keep.id,
    otherId: other.id,
    keep: kept,
    other: copy,
    after: {
      ...details,
      visits: kept.visits + copy.visits,
      spentMinor: kept.spentMinor + copy.spentMinor,
      lastVisitOn: last.at(-1) ?? null,
      credit: await joined(tx, keep.businessId, a, b),
    },
    dropped,
  };
  return { ...shown, version: sha256(JSON.stringify(shown)) };
}

/**
 * Merge `other` into `keep`. No bill, payment or journal entry is touched: the copy points at the kept customer, and
 * everything that names it is read as theirs, also what a Relay sends later. Account 1050 does not change.
 */
export async function mergeCustomers(
  tx: Tx,
  input: { keepId: string; otherId: string; version: string; userId: string; byName: string },
  businessId: string,
  visitsOf: VisitsOf,
): Promise<void> {
  await lockCustomers(tx, businessId);
  // In order, so it never waits for a refund of a bill both paid.
  for (const id of [input.keepId, input.otherId].sort()) await lockAccount(tx, id);
  const rows = await tx
    .select()
    .from(customers)
    .where(inArray(customers.id, [input.keepId, input.otherId]));
  const keep = rows.find((c) => c.id === input.keepId)!;
  const other = rows.find((c) => c.id === input.otherId)!;
  // The same merge sent twice.
  if (other.mergedIntoId === keep.id) return;
  if (keep.erasedAt || other.erasedAt)
    throw conflict('One of them was merged or deleted since: look again', 'CUSTOMERS_CHANGED');
  const preview = await previewMerge(tx, keep, other, visitsOf);
  if (preview.version !== input.version)
    throw conflict(
      'Something changed since the preview (a bill, a payment or their details): look again',
      'CUSTOMERS_CHANGED',
    );
  const accounts = await tx
    .select()
    .from(guestAccounts)
    .where(inArray(guestAccounts.customerId, [keep.id, other.id]));
  const mine = accounts.find((x) => x.customerId === keep.id);
  const theirs = accounts.find((x) => x.customerId === other.id);
  if (theirs && !mine) await tx.insert(guestAccounts).values({ ...theirs, customerId: keep.id });
  else if (theirs?.heldAt && mine && !mine.heldAt)
    await tx
      .update(guestAccounts)
      .set({
        heldAt: theirs.heldAt,
        heldByName: theirs.heldByName,
        holdReason: theirs.holdReason,
      })
      .where(eq(guestAccounts.customerId, keep.id));
  // Copies merged into this copy before follow it.
  await tx
    .update(customers)
    .set({ mergedIntoId: keep.id })
    .where(eq(customers.mergedIntoId, other.id));
  await tx
    .update(customers)
    .set({
      mergedIntoId: keep.id,
      erasedAt: new Date(),
      phone: null,
      email: null,
      note: null,
      offersOkOn: null,
      ...NO_INVOICE_DETAILS,
    })
    .where(eq(customers.id, other.id));
  const { phone, email, note, since, offersOkOn, billingAddress, taxNumber } = preview.after;
  // Whose word it is stays with it.
  const said = keep.exemptReason ? keep : other;
  await tx
    .update(customers)
    .set({
      phone,
      email,
      note,
      consentOn: since,
      offersOkOn,
      billingAddress,
      taxNumber,
      exemptReason: said.exemptReason,
      exemptCertificate: said.exemptCertificate,
      exemptByName: said.exemptByName,
      exemptAt: said.exemptAt,
    })
    .where(eq(customers.id, keep.id));
  await tx.insert(customerMerges).values({
    orgId: keep.orgId,
    businessId,
    keptCustomerId: keep.id,
    mergedCustomerId: other.id,
    byUserId: input.userId,
    byName: input.byName,
    bills: preview.other.visits,
    owedMinor: preview.other.credit?.owedMinor ?? 0,
  });
}
