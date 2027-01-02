import {
  INVOICE_FILTERS,
  invoiceSettingsInputSchema,
  newInvoiceSchema,
  updateInvoiceSchema,
  type Invoice,
  type InvoiceList,
} from '@tably/domain';
import { redirect } from 'react-router';
import { fail, type ActionResult } from '../components/bits';
import { api, apiOrThrow, type Ctx } from './api.server';
import { send, text } from './bank.server';
import { financeQuery } from './finance.server';

const ID = /^[0-9a-f-]{36}$/;
const WRONG = 'Something went wrong. Reload the page and try again.';

/** The list (`/invoices`): this year unless the page says otherwise. */
export async function loadInvoiceList(request: Request, context: Ctx) {
  const url = new URL(request.url);
  if (!url.searchParams.has('range')) url.searchParams.set('range', 'year');
  const { businessId, from, to, range, query } = await financeQuery(
    new Request(url, { headers: request.headers }),
    context,
  );
  const filter = INVOICE_FILTERS.find((f) => f === query.get('filter')) ?? 'all';
  const ask = new URLSearchParams({ from, to, filter });
  const customerId = query.get('customer') ?? '';
  if (ID.test(customerId)) ask.set('customerId', customerId);
  const list = await apiOrThrow<InvoiceList>(context, `/businesses/${businessId}/invoices?${ask}`);
  return { list, filter, range, ofOne: ask.has('customerId') };
}

const json = (form: FormData): unknown => {
  try {
    return JSON.parse(text(form, 'payload'));
  } catch {
    return null;
  }
};

/** Saves the form as a draft, new or changed, and goes on to it; with Issue… its dialog opens there. */
export async function saveDraft(
  request: Request,
  context: Ctx,
  invoiceId: string | null,
): Promise<{ error: string }> {
  const form = await request.formData();
  const typed = json(form);
  const read = invoiceId ? updateInvoiceSchema.safeParse(typed) : newInvoiceSchema.safeParse(typed);
  if (!read.success) return { error: read.error.issues[0]?.message ?? 'Check the invoice' };
  const businessId = text(form, 'businessId');
  if (!invoiceId && !ID.test(businessId)) return { error: WRONG };
  const r = await api<Invoice>(
    context,
    invoiceId ? `/invoices/${invoiceId}` : `/businesses/${businessId}/invoices`,
    { method: invoiceId ? 'PUT' : 'POST', body: read.data },
  );
  if (!r.ok) return { error: r.error?.message ?? WRONG };
  throw redirect(`/invoices/${r.data.id}${text(form, 'then') === 'issue' ? '?issue=1' : ''}`);
}

/** What an invoice's own page does: issue, throw away, withdraw, give back, send. */
export async function invoiceAction(
  request: Request,
  context: Ctx,
  id: string,
): Promise<ActionResult> {
  const form = await request.formData();
  const path = `/invoices/${id}`;
  switch (text(form, 'intent')) {
    case 'issue': {
      const r = await api(context, `${path}/issue`, {
        method: 'POST',
        body: {
          version: Number(text(form, 'version')),
          day: text(form, 'day'),
          dueOn: text(form, 'dueOn'),
          acceptLimit: form.get('acceptLimit') === 'on',
        },
      });
      return r.ok
        ? { ok: true }
        : { ok: false, error: r.error?.message ?? WRONG, code: r.error?.code };
    }
    case 'discard':
      return send(context, `${path}/discard`, {});
    case 'withdraw': {
      const reason = text(form, 'reason');
      return reason ? send(context, `${path}/withdraw`, { reason }) : fail('Say why');
    }
    case 'credit': {
      const typed = json(form);
      return typed ? send(context, `${path}/credit-notes`, typed) : fail(WRONG);
    }
    case 'send':
      return send(context, `${path}/send`, {
        id: text(form, 'recordId'),
        to: text(form, 'to'),
        creditNoteId: text(form, 'creditNoteId') || null,
      });
    default:
      return fail(WRONG);
  }
}

export async function saveInvoiceSettings(request: Request, context: Ctx): Promise<ActionResult> {
  const form = await request.formData();
  const businessId = text(form, 'businessId');
  if (!ID.test(businessId)) return fail(WRONG);
  // "INV-000100", or just 100.
  const first = /^(?:INV-?)?0*(\d{1,7})$/i.exec(text(form, 'firstNumber').replace(/\s/g, ''));
  if (!first) return fail('Type the first number, like 1 or INV-000100');
  const read = invoiceSettingsInputSchema.safeParse({
    howToPay: text(form, 'howToPay') || null,
    dueDays: text(form, 'dueDays') === '' ? null : Number(text(form, 'dueDays')),
    accountId: text(form, 'accountId') || null,
    firstNumber: Number(first[1]),
  });
  if (!read.success) return fail(read.error.issues[0]?.message ?? 'Check what you typed');
  return send(context, `/businesses/${businessId}/invoice-settings`, read.data, 'PUT');
}
