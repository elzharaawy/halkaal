import {
  CREDIT_FILTERS,
  CREDIT_PAYMENT_METHODS,
  CREDIT_PAYOUT_METHODS,
  CUSTOMER_FILTERS,
  type CustomerDetail,
  type CustomerMergePreview,
  type Customers,
  type GuestCredit,
  type Location,
} from '@tably/domain';
import { redirect } from 'react-router';
import { fail, type ActionResult } from '../components/bits';
import { api, apiOrThrow, type Ctx } from './api.server';
import { send, text, undo } from './bank.server';
import { parseMajor } from './money';
import { readLocationId } from './session.server';

const ID = /^[0-9a-f-]{36}$/;

/** The business of the selected location: customers belong to a business, not to a location. */
export async function businessOf(request: Request, context: Ctx) {
  const { locations } = await apiOrThrow<{ locations: Location[] }>(context, '/locations');
  const saved = await readLocationId(request);
  const location = locations.find((l) => l.id === saved) ?? locations[0];
  if (!location) throw new Response('Add a location first', { status: 404 });
  return { businessId: location.businessId, locationId: location.id };
}

export async function loadCustomers(request: Request, context: Ctx, all = false) {
  const query = new URL(request.url).searchParams;
  const { businessId } = await businessOf(request, context);
  const filter = CUSTOMER_FILTERS.find((f) => f === query.get('filter')) ?? 'all';
  const q = query.get('q')?.trim() ?? '';
  const ask = new URLSearchParams({ filter, q });
  if (all) ask.set('all', '1');
  const list = await apiOrThrow<Customers>(context, `/businesses/${businessId}/customers?${ask}`);
  return { list, filter, q };
}

export async function loadGuestCredit(request: Request, context: Ctx) {
  const query = new URL(request.url).searchParams;
  const { businessId, locationId } = await businessOf(request, context);
  const filter = CREDIT_FILTERS.find((f) => f === query.get('filter')) ?? 'owing';
  const q = query.get('q')?.trim() ?? '';
  const list = await apiOrThrow<GuestCredit>(
    context,
    `/businesses/${businessId}/guest-credit?${new URLSearchParams({ filter, q })}`,
  );
  return { list, filter, q, locationId };
}

export async function loadCustomer(request: Request, context: Ctx, id: string) {
  const [customer, locationId] = await Promise.all([
    apiOrThrow<CustomerDetail>(context, `/customers/${id}`),
    readLocationId(request),
  ]);
  return { customer, locationId };
}

/** Two copies of one customer: the list to choose the other from, then what merging them does. */
export async function loadMerge(request: Request, context: Ctx, id: string) {
  const query = new URL(request.url).searchParams;
  const { customer } = await loadCustomer(request, context, id);
  const other = query.get('with') ?? '';
  if (ID.test(other))
    return {
      customer,
      q: '',
      choices: [],
      preview: await apiOrThrow<CustomerMergePreview>(
        context,
        `/customers/${customer.id}/merge?otherId=${other}`,
      ),
    };
  // The same first name, to begin with.
  const q = query.get('q')?.trim() ?? customer.name.split(/\s+/)[0] ?? '';
  const list = await apiOrThrow<Customers>(
    context,
    `/businesses/${customer.businessId}/customers?${new URLSearchParams({ q })}`,
  );
  return { customer, q, choices: list.rows.filter((r) => r.id !== customer.id), preview: null };
}

/** Every change the customer pages make: their dialogs post here from whichever page they are on. */
export async function customerAction(
  request: Request,
  context: Ctx,
): Promise<ActionResult | Response> {
  const form = await request.formData();
  const intent = text(form, 'intent');
  if (intent === 'undo') return undo(context, form);
  const id = text(form, 'id');
  if (!ID.test(id)) return fail('Something went wrong');
  const amount = () => parseMajor(text(form, 'amount'));

  switch (intent) {
    case 'add':
    case 'edit': {
      const body = {
        name: text(form, 'name'),
        isCompany: form.get('isCompany') === 'on',
        phone: text(form, 'phone') || null,
        email: text(form, 'email') || null,
        note: text(form, 'note') || null,
        offersOk: form.get('offersOk') === 'on',
        billingAddress: text(form, 'billingAddress') || null,
        taxNumber: text(form, 'taxNumber') || null,
        exemptReason: text(form, 'exemptReason') || null,
        exemptCertificate: text(form, 'exemptCertificate') || null,
      };
      if (!body.exemptReason !== !body.exemptCertificate)
        return fail('Give the reason and the number of the certificate, or neither');
      if (intent === 'edit') return send(context, `/customers/${id}`, body, 'PUT');
      if (form.get('consent') !== 'on')
        return fail('Ask the customer first: their details are kept only if they agree');
      return send(context, `/businesses/${id}/customers`, { ...body, consent: true });
    }
    case 'delete': {
      const r = await api(context, `/customers/${id}`, { method: 'DELETE' });
      return r.ok ? redirect('/customers') : fail(r.error?.message ?? 'Something went wrong');
    }
    case 'merge': {
      const r = await api(context, `/customers/${id}/merge`, {
        method: 'POST',
        body: { otherId: text(form, 'otherId'), version: text(form, 'version') },
      });
      return r.ok ? redirect(`/customers/${id}`) : fail(r.error?.message ?? 'Something went wrong');
    }
    case 'account': {
      const limitMinor = parseMajor(text(form, 'limit'));
      if (limitMinor === null || limitMinor < 0) return fail('Type a limit, like 200.00');
      const dueDays = Number(text(form, 'dueDays'));
      if (!Number.isInteger(dueDays)) return fail('Type a number of days, like 30');
      return send(context, `/customers/${id}/credit`, { limitMinor, dueDays }, 'PUT');
    }
    case 'hold': {
      const reason = text(form, 'reason');
      if (!reason) return fail('Say why');
      return send(context, `/customers/${id}/credit/hold`, { reason });
    }
    case 'release':
      return send(context, `/customers/${id}/credit/hold`, { reason: null });
    case 'pay':
    case 'pay-back': {
      const amountMinor = amount();
      if (amountMinor === null || amountMinor <= 0) return fail('Type an amount, like 42.50');
      const methods = intent === 'pay' ? CREDIT_PAYMENT_METHODS : CREDIT_PAYOUT_METHODS;
      const where = intent === 'pay' ? 'payments' : 'payouts';
      return send(context, `/customers/${id}/credit/${where}`, {
        id: text(form, 'recordId'),
        amountMinor,
        paidOn: text(form, 'paidOn'),
        method: methods.find((m) => m === text(form, 'method')) ?? 'bank',
        locationId: text(form, 'locationId'),
        reference: text(form, 'reference') || null,
      });
    }
    case 'write-off': {
      const amountMinor = amount();
      if (amountMinor === null || amountMinor <= 0) return fail('Type an amount, like 42.50');
      if (!text(form, 'reason')) return fail('Say why');
      return send(context, `/customers/${id}/credit/write-offs`, {
        id: text(form, 'recordId'),
        amountMinor,
        reason: text(form, 'reason'),
        own: text(form, 'own') === '1',
      });
    }
    case 'approve-write-off':
      return send(context, `/write-off-requests/${id}/approve`, {});
    case 'withdraw-write-off':
      return send(context, `/write-off-requests/${id}/withdraw`, {});
    case 'reject-write-off': {
      const reason = text(form, 'reason');
      if (!reason) return fail('Say why');
      return send(context, `/write-off-requests/${id}/reject`, { reason });
    }
    case 'settings': {
      const limitMinor = parseMajor(text(form, 'limit'));
      if (limitMinor === null || limitMinor < 0) return fail('Type a limit, like 200.00');
      const [dueDays, holdDays] = [Number(text(form, 'dueDays')), Number(text(form, 'holdDays'))];
      const auto = form.get('autoHold') === 'on';
      if (!Number.isInteger(dueDays)) return fail('Type a number of days, like 30');
      if (auto && !(Number.isInteger(holdDays) && holdDays >= 1))
        return fail('Type after how many days late, like 30');
      return send(
        context,
        `/businesses/${id}/guest-credit/settings`,
        { limitMinor, dueDays, holdDays: auto ? holdDays : null },
        'PUT',
      );
    }
    default:
      return fail('Something went wrong');
  }
}
