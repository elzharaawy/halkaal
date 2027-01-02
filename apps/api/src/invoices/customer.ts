import { schema } from '@tably/db/pg';
import { invoiceNo } from '@tably/domain';
import { and, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';
import type { AccessClaims } from '../auth/claims';
import type { Tx } from '../db';
import { nameOf } from '../finance/bank';

const { invoiceBills, invoiceMails, invoices } = schema;

/** The invoice that lists each bill of these customers (their own ids and those of copies merged into them), if any does. */
export async function billsOnInvoices(tx: Tx, customerIds: readonly string[]) {
  const rows = await tx
    .select({ orderId: invoiceBills.orderId, id: invoices.id, number: invoices.number })
    .from(invoiceBills)
    .innerJoin(invoices, eq(invoices.id, invoiceBills.invoiceId))
    .where(and(inArray(invoiceBills.customerId, [...customerIds]), eq(invoiceBills.live, true)));
  return new Map(rows.map((r) => [r.orderId, { id: r.id, number: invoiceNo(r.number!) }]));
}

/**
 * A customer asked to be deleted: their drafts are thrown away with what was typed on them, and addresses invoices were
 * sent to go. What was issued stays as it was printed: the business has to keep it.
 */
export async function forgetOnInvoices(
  tx: Tx,
  c: AccessClaims,
  customerIds: readonly string[],
): Promise<void> {
  const theirs = inArray(invoices.customerId, [...customerIds]);
  await tx
    .update(invoices)
    .set({
      status: 'discarded',
      note: null,
      theirOrderNo: null,
      closedByName: await nameOf(tx, c.sub),
      closedAt: new Date(),
      closedReason: 'The customer was deleted',
    })
    .where(and(theirs, eq(invoices.status, 'draft')));
  await tx
    .update(invoices)
    .set({ note: null, theirOrderNo: null })
    .where(
      and(
        theirs,
        eq(invoices.status, 'discarded'),
        or(isNotNull(invoices.note), isNotNull(invoices.theirOrderNo)),
      ),
    );
  await tx
    .update(invoiceMails)
    .set({ toAddress: null })
    .where(
      and(
        isNotNull(invoiceMails.toAddress),
        sql`${invoiceMails.invoiceId} in (select id from invoices where ${theirs})`,
      ),
    );
}
