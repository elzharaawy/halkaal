import { schema } from '@tably/db/pg';
import {
  addDays,
  MAX_QUOTATION_DAYS,
  newId,
  quotationNo,
  type NewQuotation,
  type SendQuotation,
  type UpdateQuotation,
} from '@tably/domain';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { createHmac } from 'node:crypto';
import type { AccessClaims } from '../auth/claims';
import { sha256 } from '../auth/crypto';
import { assertLocationAccess, conflict } from '../authz';
import { businessDay, customerIn, keptId } from '../customers/accounts';
import type { Tx } from '../db';
import { AppError, notFound } from '../errors';
import { nameOf } from '../finance/bank';
import { assertVenue } from '../head-office';
import { settingsOf, takeNumber } from '../invoices/settings';
import { changedRates, exemptOr409, printedOf, workOut } from '../invoices/write';

/*
 * What changes a quotation (docs/phase-9-plan.md §7.12). Whoever does holds the customer first (so nobody deletes them in
 * between), then the quotation, then the numbers. Nothing here posts anything.
 */

const {
  customers,
  invoiceLines,
  invoices,
  locations,
  quotationAnswers,
  quotationLines,
  quotationMails,
  quotationVersions,
  quotations,
} = schema;
export type QuotationDb = typeof quotations.$inferSelect;
export type VersionDb = typeof quotationVersions.$inferSelect;

/** The secret in a version's link, worked out again whenever it is needed; only its hash is stored. */
export const quotationToken = (key: string, versionId: string) =>
  createHmac('sha256', `${key}\u0000tably-quotation`).update(versionId).digest('base64url');
export const quotationTokenHash = (token: string) => sha256(`quotation:${token}`);

export async function reachQuotation(tx: Tx, c: AccessClaims, id: string) {
  const [quotation] = await tx.select().from(quotations).where(eq(quotations.id, id));
  if (!quotation) throw notFound('Quotation not found');
  const [location] = await tx
    .select()
    .from(locations)
    .where(eq(locations.id, quotation.locationId));
  assertLocationAccess(c, location!);
  return { quotation, location: location! };
}

/** Kept as they are until the end: a customer being deleted waits, or is seen as deleted. */
async function holdCustomer(tx: Tx, businessId: string, customerId: string) {
  const id = await keptId(tx, customerId);
  await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, id)).for('share');
  return customerIn(tx, businessId, await keptId(tx, id));
}

const lockQuotation = async (tx: Tx, id: string) =>
  (await tx.select().from(quotations).where(eq(quotations.id, id)).for('update'))[0]!;

export const versionsOf = (tx: Tx, quotationId: string) =>
  tx
    .select()
    .from(quotationVersions)
    .where(eq(quotationVersions.quotationId, quotationId))
    .orderBy(desc(quotationVersions.versionNo));

export const answersOf = (tx: Tx, quotationId: string) =>
  tx.select().from(quotationAnswers).where(eq(quotationAnswers.quotationId, quotationId));

function assertSeen(q: QuotationDb, revision: number) {
  if (q.status === 'withdrawn' || q.status === 'discarded')
    throw conflict(
      `${q.closedByName} ${q.status === 'withdrawn' ? 'withdrew' : 'threw away'} this quotation`,
      'QUOTATION_CLOSED',
    );
  if (q.revision !== revision)
    throw conflict(
      `${q.updatedByName} changed this quotation since: look again`,
      'QUOTATION_CHANGED',
    );
}

async function assertNoYes(tx: Tx, quotationId: string) {
  if ((await answersOf(tx, quotationId)).some((a) => a.answer === 'yes'))
    throw conflict('It was accepted: go on with its draft invoice', 'ALREADY_ACCEPTED');
}

/** What was typed, checked and worked out as on an invoice. */
async function versionFrom(tx: Tx, businessId: string, b: NewQuotation | UpdateQuotation) {
  const customer = await customerIn(tx, businessId, await keptId(tx, b.customerId));
  if (b.noTax) exemptOr409(customer);
  const { rows, ...amounts } = await workOut(tx, businessId, b.lines, b.noTax);
  if (amounts.totalMinor <= 0)
    throw new AppError(400, 'NOTHING_TO_OFFER', 'A quotation for $0.00 offers nothing');
  return {
    head: {
      title: b.title,
      note: b.note,
      noTax: b.noTax,
      ...amounts,
      lineCount: rows.length,
    },
    rows,
  };
}

async function venueOf(tx: Tx, c: AccessClaims, businessId: string, locationId: string) {
  const [loc] = await tx.select().from(locations).where(eq(locations.id, locationId));
  if (!loc || loc.businessId !== businessId) throw notFound('Location not found');
  assertLocationAccess(c, loc);
  await assertVenue(tx, loc.id);
  return loc;
}

/** A new draft; the same form sent twice makes one. */
export async function createQuotation(
  tx: Tx,
  c: AccessClaims,
  businessId: string,
  b: NewQuotation,
): Promise<{ isNew: boolean }> {
  const formHash = sha256(JSON.stringify(b));
  const again = async () => {
    const [row] = await tx.select().from(quotations).where(eq(quotations.id, b.id));
    if (!row) return false;
    if (row.businessId !== businessId || row.formHash !== formHash)
      throw conflict(
        'That quotation was saved before with something else on it',
        'QUOTATION_EXISTS',
      );
    await reachQuotation(tx, c, b.id);
    return true;
  };
  if (await again()) return { isNew: false };
  const loc = await venueOf(tx, c, businessId, b.locationId);
  const customer = await holdCustomer(tx, businessId, b.customerId);
  const { head, rows } = await versionFrom(tx, businessId, b);
  const byName = await nameOf(tx, c.sub);
  const [row] = await tx
    .insert(quotations)
    .values({
      id: b.id,
      orgId: c.org,
      businessId,
      locationId: loc.id,
      customerId: customer.id,
      formHash,
      createdByUserId: c.sub,
      createdByName: byName,
      updatedByName: byName,
    })
    .onConflictDoNothing()
    .returning({ id: quotations.id });
  if (!row) {
    if (await again()) return { isNew: false };
    throw conflict('That id belongs to another record', 'QUOTATION_EXISTS');
  }
  const versionId = newId();
  await tx
    .insert(quotationVersions)
    .values({ id: versionId, orgId: c.org, quotationId: b.id, versionNo: 1, ...head });
  await tx
    .insert(quotationLines)
    .values(rows.map((l) => ({ ...l, id: newId(), versionId, orgId: c.org })));
  return { isNew: true };
}

const dropVersion = async (tx: Tx, versionId: string) => {
  await tx.delete(quotationLines).where(eq(quotationLines.versionId, versionId));
  await tx.delete(quotationVersions).where(eq(quotationVersions.id, versionId));
};

/** Replaces the version not sent yet, or starts the next one: what was sent stays as it is, and its link works on. */
export async function saveQuotation(tx: Tx, c: AccessClaims, id: string, b: UpdateQuotation) {
  const { quotation: seen } = await reachQuotation(tx, c, id);
  const customer = await holdCustomer(tx, seen.businessId, b.customerId);
  const q = await lockQuotation(tx, id);
  assertSeen(q, b.revision);
  await assertNoYes(tx, id);
  if (
    q.number !== null &&
    (q.locationId !== b.locationId || (await keptId(tx, q.customerId)) !== customer.id)
  )
    throw conflict(
      'It was sent: make a new quotation for another customer or venue',
      'QUOTATION_SENT',
    );
  await venueOf(tx, c, q.businessId, b.locationId);
  const { head, rows } = await versionFrom(tx, q.businessId, b);
  const [last] = await versionsOf(tx, id);
  const versionId = newId();
  const versionNo = last!.sentAt ? last!.versionNo + 1 : last!.versionNo;
  if (!last!.sentAt) await dropVersion(tx, last!.id);
  await tx
    .insert(quotationVersions)
    .values({ id: versionId, orgId: c.org, quotationId: id, versionNo, ...head });
  await tx
    .insert(quotationLines)
    .values(rows.map((l) => ({ ...l, id: newId(), versionId, orgId: c.org })));
  await tx
    .update(quotations)
    .set({
      ...(q.number === null ? { customerId: customer.id, locationId: b.locationId } : {}),
      revision: q.revision + 1,
      updatedByName: await nameOf(tx, c.sub),
    })
    .where(eq(quotations.id, id));
}

/** Sends the version as it was seen: it never changes again, and gets its own secret link. The first one takes a number. */
export async function sendQuotation(
  tx: Tx,
  c: AccessClaims,
  id: string,
  b: SendQuotation,
  key: string,
) {
  const { quotation: seen, location } = await reachQuotation(tx, c, id);
  const customer = await holdCustomer(tx, seen.businessId, seen.customerId);
  const q = await lockQuotation(tx, id);
  const [version] = await versionsOf(tx, id);
  if (version!.sentAt) {
    // Asked twice: the first one did it. A change that was dropped meanwhile was never sent.
    if (version!.id === b.versionId && version!.lastDay === b.lastDay && q.status === 'sent')
      return;
    assertSeen(q, b.revision);
    throw conflict('It was sent already: change it first', 'ALREADY_SENT');
  }
  assertSeen(q, b.revision);
  await assertNoYes(tx, id);
  const today = await businessDay(tx, q.businessId);
  if (b.lastDay < today || b.lastDay > addDays(today, MAX_QUOTATION_DAYS))
    throw new AppError(400, 'BAD_DATE', 'Choose a last day from today, at most a year ahead');
  const changed = await changedRates(tx, await linesOf(tx, version!.id));
  if (changed.length && !version!.noTax)
    throw conflict(
      `${changed.join(', ')} changed since this was saved: open it and save it again`,
      'RATES_CHANGED',
    );
  const exempt = version!.noTax ? exemptOr409(customer) : null;
  const { printed } = await printedOf(tx, customer, location, null);
  const byName = await nameOf(tx, c.sub);
  const number = q.number ?? (await takeNumber(tx, c.org, q.businessId, 'quotation'));
  await tx
    .update(quotationVersions)
    .set({
      lastDay: b.lastDay,
      tokenHash: quotationTokenHash(quotationToken(key, version!.id)),
      printed: { seller: printed.seller, customer: printed.customer },
      exemptReason: exempt?.reason ?? null,
      exemptCertificate: exempt?.certificate ?? null,
      sentAt: new Date(),
      sentByUserId: c.sub,
      sentByName: byName,
    })
    .where(eq(quotationVersions.id, version!.id));
  await tx
    .update(quotations)
    .set({ status: 'sent', number, revision: q.revision + 1, updatedByName: byName })
    .where(eq(quotations.id, id));
}

export const linesOf = (tx: Tx, versionId: string) =>
  tx
    .select()
    .from(quotationLines)
    .where(eq(quotationLines.versionId, versionId))
    .orderBy(asc(quotationLines.lineNo));

export interface Answer {
  versionId: string;
  answer: 'yes' | 'no';
  name: string;
  reason: string | null;
  /** Staff who wrote down an answer given by phone; null = on the link. */
  recordedBy: AccessClaims | null;
}

/**
 * The customer's answer to one version: once, for good. A yes makes the draft invoice with exactly what was accepted, in
 * the same transaction, and drops a change not sent yet. On the link only until the last day ends.
 */
export async function answerQuotation(tx: Tx, q0: QuotationDb, a: Answer): Promise<void> {
  const customer = await holdCustomer(tx, q0.businessId, q0.customerId);
  const q = await lockQuotation(tx, q0.id);
  if (q.status !== 'sent') throw notFound('No such quotation');
  const versions = await versionsOf(tx, q.id);
  const last = versions.find((v) => v.sentAt)!;
  if (last.id !== a.versionId)
    throw conflict('There is a newer version of this quotation: answer that one', 'NEWER_VERSION');
  const before = (await answersOf(tx, q.id)).find((x) => x.versionId === last.id);
  if (before) {
    if (before.answer === a.answer && before.name === a.name) return;
    throw conflict(
      `It was ${before.answer === 'yes' ? 'accepted' : 'declined'} already`,
      'ALREADY_ANSWERED',
    );
  }
  if (!a.recordedBy && last.lastDay! < (await businessDay(tx, q.businessId)))
    throw conflict('Its last day is over: ask for a new quotation', 'QUOTATION_ENDED');
  for (const v of versions) if (!v.sentAt) await dropVersion(tx, v.id);
  const recordedByName = a.recordedBy ? await nameOf(tx, a.recordedBy.sub) : null;
  await tx.insert(quotationAnswers).values({
    orgId: q.orgId,
    quotationId: q.id,
    versionId: last.id,
    answer: a.answer,
    name: a.name,
    reason: a.answer === 'no' ? a.reason : null,
    recordedByUserId: a.recordedBy?.sub ?? null,
    recordedByName,
  });
  // A revision seen before the answer is an old one.
  await tx
    .update(quotations)
    .set({ revision: q.revision + 1 })
    .where(eq(quotations.id, q.id));
  if (a.answer === 'no') return;
  const invoiceId = newId();
  const by = recordedByName ?? quotationNo(q.number!);
  await tx.insert(invoices).values({
    id: invoiceId,
    orgId: q.orgId,
    businessId: q.businessId,
    locationId: q.locationId,
    customerId: customer.id,
    quotationId: q.id,
    kind: 'sale',
    dueDays: (await settingsOf(tx, q.businessId)).dueDays,
    note: `Quotation ${quotationNo(q.number!)}: ${last.title}`,
    noTax: last.noTax,
    netMinor: last.netMinor,
    taxMinor: last.taxMinor,
    totalMinor: last.totalMinor,
    lineCount: last.lineCount,
    formHash: sha256(`quotation:${q.id}`),
    createdByUserId: a.recordedBy?.sub ?? last.sentByUserId!,
    createdByName: by,
    updatedByName: by,
  });
  await tx.insert(invoiceLines).values(
    (await linesOf(tx, last.id)).map(({ id: _id, versionId: _v, ...l }) => ({
      ...l,
      id: newId(),
      invoiceId,
    })),
  );
}

export async function withdrawQuotation(tx: Tx, c: AccessClaims, id: string, reason: string) {
  await reachQuotation(tx, c, id);
  const q = await lockQuotation(tx, id);
  if (q.status === 'withdrawn' && q.closedReason === reason) return;
  if (q.status !== 'sent') throw conflict('Only a sent quotation is withdrawn', 'NOT_SENT');
  await assertNoYes(tx, id);
  for (const v of await versionsOf(tx, id)) if (!v.sentAt) await dropVersion(tx, v.id);
  const byName = await nameOf(tx, c.sub);
  await tx
    .update(quotations)
    .set({
      status: 'withdrawn',
      closedAt: new Date(),
      closedByName: byName,
      closedReason: reason,
      revision: q.revision + 1,
      updatedByName: byName,
    })
    .where(eq(quotations.id, id));
}

/** Throws away what was not sent: the whole draft, or only the change to one that was sent. */
export async function discardQuotation(tx: Tx, c: AccessClaims, id: string) {
  await reachQuotation(tx, c, id);
  const q = await lockQuotation(tx, id);
  if (q.status === 'discarded') return;
  const [last] = await versionsOf(tx, id);
  if (last!.sentAt) throw conflict('It was sent: withdraw it instead', 'ALREADY_SENT');
  const byName = await nameOf(tx, c.sub);
  if (q.status === 'sent') await dropVersion(tx, last!.id);
  await tx
    .update(quotations)
    .set({
      ...(q.status === 'draft'
        ? { status: 'discarded' as const, closedAt: new Date(), closedByName: byName }
        : {}),
      revision: q.revision + 1,
      updatedByName: byName,
    })
    .where(eq(quotations.id, id));
}

/**
 * A customer asked to be deleted: open quotations end and their links with them, and their name, address and words go.
 * Numbers, lines and amounts stay.
 */
export async function forgetOnQuotations(tx: Tx, c: AccessClaims, customerIds: readonly string[]) {
  const theirs = await tx
    .select()
    .from(quotations)
    .where(inArray(quotations.customerId, [...customerIds]))
    .for('update');
  if (theirs.length === 0) return;
  const ids = theirs.map((q) => q.id);
  const accepted = new Set(
    (
      await tx
        .select({ id: quotationAnswers.quotationId })
        .from(quotationAnswers)
        .where(and(inArray(quotationAnswers.quotationId, ids), eq(quotationAnswers.answer, 'yes')))
    ).map((r) => r.id),
  );
  const closed = {
    closedAt: new Date(),
    closedByName: await nameOf(tx, c.sub),
    closedReason: 'The customer was deleted',
    revision: sql`${quotations.revision} + 1`,
  };
  for (const q of theirs) {
    if (q.status === 'sent' && !accepted.has(q.id))
      await tx
        .update(quotations)
        .set({ status: 'withdrawn', ...closed })
        .where(eq(quotations.id, q.id));
    if (q.status === 'draft')
      await tx
        .update(quotations)
        .set({ status: 'discarded', ...closed })
        .where(eq(quotations.id, q.id));
  }
  const versions = await tx
    .update(quotationVersions)
    .set({ note: null, printed: null, exemptReason: null, exemptCertificate: null })
    .where(inArray(quotationVersions.quotationId, ids))
    .returning({
      id: quotationVersions.id,
      sentAt: quotationVersions.sentAt,
      of: quotationVersions.quotationId,
    });
  // A change that was never sent, to one that was.
  for (const v of versions)
    if (!v.sentAt && theirs.find((q) => q.id === v.of)!.status === 'sent')
      await dropVersion(tx, v.id);
  await tx
    .update(quotationAnswers)
    .set({ name: null, reason: null })
    .where(inArray(quotationAnswers.quotationId, ids));
  await tx
    .update(quotationMails)
    .set({ toAddress: null })
    .where(
      inArray(
        quotationMails.versionId,
        versions.map((v) => v.id),
      ),
    );
}

/** The quotations of these businesses with a yes whose draft invoice nobody issued or threw away. */
export const yesWithDraft = and(
  eq(invoices.status, 'draft'),
  sql`${invoices.quotationId} is not null`,
);
