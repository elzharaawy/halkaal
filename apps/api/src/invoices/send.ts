import { schema } from '@tably/db/pg';
import { formatMinor, type Invoice, type SendInvoice } from '@tably/domain';
import { dayText, invoicePdf } from '@tably/report-files';
import { and, eq } from 'drizzle-orm';
import type { AccessClaims } from '../auth/claims';
import { conflict } from '../authz';
import { withTenant, type Db } from '../db';
import { AppError, notFound } from '../errors';
import { nameOf } from '../finance/bank';
import type { Mailer } from '../mail';
import { reachInvoice } from './write';

const { invoiceMails } = schema;

/** The credit note asked for, or undefined for the invoice itself. */
export function noteOf(invoice: Invoice, creditNoteId: string | null | undefined) {
  if (!creditNoteId) return undefined;
  const note = invoice.creditNotes.find((n) => n.id === creditNoteId);
  if (!note) throw notFound('Credit note not found');
  return note;
}

/**
 * E-mails an issued invoice, or a credit note of it, as a PDF. Who asked, when and to whom is written before it goes, and
 * the same form sent twice sends one mail; one that failed is tried again. Money never depends on it.
 */
export async function sendInvoice(
  db: Db,
  mailer: Mailer,
  c: AccessClaims,
  invoice: Invoice,
  b: SendInvoice,
): Promise<void> {
  if (invoice.status !== 'issued')
    throw conflict('Only an issued invoice can be sent', 'NOT_ISSUED');
  if (invoice.customer.id === null)
    throw conflict('This customer was deleted: nothing is sent to them', 'CUSTOMER_DELETED');
  if (!mailer.delivers)
    throw conflict(
      'E-mail is not set up here, so nothing would be sent: download the PDF and send it yourself',
      'NO_MAIL_SERVICE',
    );
  const note = noteOf(invoice, b.creditNoteId);
  const to = b.to.toLowerCase();
  const mine = await withTenant(db, c.org, async (tx) => {
    await reachInvoice(tx, c, invoice.id);
    const [row] = await tx
      .insert(invoiceMails)
      .values({
        id: b.id,
        orgId: c.org,
        invoiceId: invoice.id,
        creditNoteId: note?.id ?? null,
        toAddress: to,
        byUserId: c.sub,
        byName: await nameOf(tx, c.sub),
      })
      .onConflictDoNothing()
      .returning({ id: invoiceMails.id });
    if (row) return true;
    const [before] = await tx
      .select()
      .from(invoiceMails)
      .where(eq(invoiceMails.id, b.id))
      .for('update');
    if (
      !before ||
      before.invoiceId !== invoice.id ||
      before.creditNoteId !== (note?.id ?? null) ||
      before.toAddress !== to
    )
      throw conflict('That id belongs to another e-mail: start again', 'MAIL_EXISTS');
    if (before.status !== 'failed') return false;
    await tx.update(invoiceMails).set({ status: 'sending' }).where(eq(invoiceMails.id, b.id));
    return true;
  });
  if (!mine) return;
  const result = (status: 'sent' | 'failed') =>
    withTenant(db, c.org, (tx) =>
      tx
        .update(invoiceMails)
        .set({ status })
        .where(and(eq(invoiceMails.id, b.id), eq(invoiceMails.status, 'sending'))),
    );
  try {
    const { seller, customer } = invoice.printed!;
    const number = note?.number ?? invoice.number!;
    const file = await invoicePdf(invoice, note ? { creditNote: note } : {});
    await mailer.send({
      to,
      subject: `${note ? 'Credit note' : 'Invoice'} ${number} from ${seller.name}`,
      text: [
        `Hello ${customer.name},`,
        note
          ? `Attached is credit note ${number} for invoice ${invoice.number}: ${formatMinor(note.totalMinor)} less to pay.`
          : `Attached is invoice ${number} for ${formatMinor(invoice.totalMinor)}, due ${dayText(invoice.dueOn!)}.`,
        ...(note ? [] : [`Please write ${number} with your payment.`]),
        `Thank you,\n${seller.name}`,
      ].join('\n\n'),
      attachments: [{ filename: `${number}.pdf`, contentType: 'application/pdf', content: file }],
      // A second try after a failure is another send.
      idempotencyKey: `invoice-${b.id}`,
    });
  } catch {
    await result('failed');
    throw new AppError(
      502,
      'MAIL_FAILED',
      'The e-mail could not be sent. Nothing else changed: try again, or download the PDF',
    );
  }
  await result('sent');
}
