import { schema } from '@tably/db/pg';
import { formatMinor, lastSent, type MailQuotation, type Quotation } from '@tably/domain';
import { dayText, quotationPdf } from '@tably/report-files';
import { and, eq } from 'drizzle-orm';
import type { AccessClaims } from '../auth/claims';
import { conflict } from '../authz';
import { withTenant, type Db } from '../db';
import { AppError } from '../errors';
import { nameOf } from '../finance/bank';
import type { Mailer } from '../mail';
import { reachQuotation } from './write';

const { quotationMails } = schema;

/**
 * E-mails the last version sent, with its link and the PDF. Kept before it goes; the same form sends one mail, and one that
 * failed is tried again. The quotation is sent whatever becomes of the mail.
 */
export async function mailQuotation(
  db: Db,
  mailer: Mailer,
  c: AccessClaims,
  q: Quotation,
  b: MailQuotation,
): Promise<void> {
  const v = lastSent(q);
  if (q.status !== 'sent' || !v) throw conflict('Send the quotation first', 'NOT_SENT');
  if (q.customer.id === null)
    throw conflict('This customer was deleted: nothing is sent to them', 'CUSTOMER_DELETED');
  if (!v.link)
    throw conflict('The key of this link was changed: make a new version', 'LINK_TOO_OLD');
  if (!mailer.delivers)
    throw conflict(
      'E-mail is not set up here, so nothing would be sent: copy the link and send it yourself',
      'NO_MAIL_SERVICE',
    );
  const to = b.to.toLowerCase();
  const mine = await withTenant(db, c.org, async (tx) => {
    await reachQuotation(tx, c, q.id);
    const [row] = await tx
      .insert(quotationMails)
      .values({
        id: b.id,
        orgId: c.org,
        versionId: v.id,
        toAddress: to,
        byUserId: c.sub,
        byName: await nameOf(tx, c.sub),
      })
      .onConflictDoNothing()
      .returning({ id: quotationMails.id });
    if (row) return true;
    const [before] = await tx
      .select()
      .from(quotationMails)
      .where(eq(quotationMails.id, b.id))
      .for('update');
    if (!before || before.versionId !== v.id || before.toAddress !== to)
      throw conflict('That id belongs to another e-mail: start again', 'MAIL_EXISTS');
    if (before.status !== 'failed') return false;
    await tx.update(quotationMails).set({ status: 'sending' }).where(eq(quotationMails.id, b.id));
    return true;
  });
  if (!mine) return;
  const result = (status: 'sent' | 'failed') =>
    withTenant(db, c.org, (tx) =>
      tx
        .update(quotationMails)
        .set({ status })
        .where(and(eq(quotationMails.id, b.id), eq(quotationMails.status, 'sending'))),
    );
  try {
    const { seller, customer } = v.printed!;
    await mailer.send({
      to,
      subject: `Quotation ${q.number} from ${seller.name}`,
      text: [
        `Hello ${customer.name},`,
        `Attached is quotation ${q.number} for ${v.title}: ${formatMinor(v.totalMinor)}. The prices hold until ${dayText(v.lastDay!)}.`,
        `See it and answer yes or no here:\n${v.link}`,
        'You pay nothing now. Keep the link to yourself: whoever has it can answer.',
        `Thank you,\n${seller.name}`,
      ].join('\n\n'),
      attachments: [
        {
          filename: `${q.number}.pdf`,
          contentType: 'application/pdf',
          content: await quotationPdf(q, v),
        },
      ],
      idempotencyKey: `quotation-${b.id}`,
    });
  } catch {
    await result('failed');
    throw new AppError(
      502,
      'MAIL_FAILED',
      'The quotation is sent, but not the e-mail: try again, or copy the link and send it yourself',
    );
  }
  await result('sent');
}
