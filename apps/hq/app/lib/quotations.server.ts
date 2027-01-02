import {
  mailQuotationSchema,
  newQuotationSchema,
  updateQuotationSchema,
  type Quotation,
} from '@tably/domain';
import { redirect } from 'react-router';
import { fail, type ActionResult } from '../components/bits';
import { api, type Ctx } from './api.server';
import { send, text } from './bank.server';

const ID = /^[0-9a-f-]{36}$/;
const WRONG = 'Something went wrong. Reload the page and try again.';

/** Saves the form as a draft or as a change not sent yet, and goes on to it; with Send… its dialog opens there. */
export async function saveQuotation(
  request: Request,
  context: Ctx,
  id: string | null,
): Promise<{ error: string }> {
  const form = await request.formData();
  let typed: unknown = null;
  try {
    typed = JSON.parse(text(form, 'payload'));
  } catch {
    // Refused below.
  }
  const read = id ? updateQuotationSchema.safeParse(typed) : newQuotationSchema.safeParse(typed);
  if (!read.success) return { error: read.error.issues[0]?.message ?? 'Check the quotation' };
  const businessId = text(form, 'businessId');
  if (!id && !ID.test(businessId)) return { error: WRONG };
  const r = await api<Quotation>(
    context,
    id ? `/quotations/${id}` : `/businesses/${businessId}/quotations`,
    { method: id ? 'PUT' : 'POST', body: read.data },
  );
  if (!r.ok) return { error: r.error?.message ?? WRONG };
  throw redirect(`/quotations/${r.data.id}${text(form, 'then') === 'send' ? '?send=1' : ''}`);
}

export async function quotationAction(
  request: Request,
  context: Ctx,
  id: string,
): Promise<ActionResult> {
  const form = await request.formData();
  const path = `/quotations/${id}`;
  const mail = () =>
    mailQuotationSchema.safeParse({ id: text(form, 'recordId'), to: text(form, 'to') });
  switch (text(form, 'intent')) {
    case 'send': {
      const to = text(form, 'to') ? mail() : null;
      if (to && !to.success) return fail(to.error.issues[0]?.message ?? WRONG);
      const sent = await send(context, `${path}/send`, {
        revision: Number(text(form, 'revision')),
        versionId: text(form, 'versionId'),
        lastDay: text(form, 'lastDay'),
      });
      // It is sent now, whatever becomes of the e-mail: the page lists that one as sent or not.
      if (sent.ok && to) await send(context, `${path}/mail`, to.data);
      return sent;
    }
    case 'mail': {
      const to = mail();
      return to.success
        ? send(context, `${path}/mail`, to.data)
        : fail(to.error.issues[0]?.message ?? WRONG);
    }
    case 'answer':
      return send(context, `${path}/answer`, {
        versionId: text(form, 'versionId'),
        answer: text(form, 'answer'),
        name: text(form, 'name'),
        reason: text(form, 'reason') || null,
      });
    case 'withdraw': {
      const reason = text(form, 'reason');
      return reason ? send(context, `${path}/withdraw`, { reason }) : fail('Say why');
    }
    case 'discard':
      return send(context, `${path}/discard`);
    default:
      return fail(WRONG);
  }
}
