import type { StaffCredit } from '@tably/domain';
import { fail, type ActionResult } from '../components/bits';
import { apiOrThrow, type Ctx } from './api.server';
import { send, text } from './bank.server';
import { businessOf, creditAction, termsOf } from './customers.server';

export async function loadStaffCredit(request: Request, context: Ctx) {
  const { businessId } = await businessOf(request, context);
  return apiOrThrow<StaffCredit>(context, `/businesses/${businessId}/staff-credit`);
}

/** Every change the staff credit pages make. */
export async function staffCreditAction(request: Request, context: Ctx): Promise<ActionResult> {
  const form = await request.formData();
  const intent = text(form, 'intent');
  if (intent === 'settings' || intent === 'open') {
    const terms = termsOf(form);
    if (typeof terms === 'string') return fail(terms);
    const business = `/businesses/${encodeURIComponent(text(form, 'businessId'))}/staff-credit`;
    return intent === 'settings'
      ? send(
          context,
          `${business}/settings`,
          { ...terms, enabled: form.get('enabled') === 'on' },
          'PUT',
        )
      : send(context, `${business}/accounts`, { ...terms, membershipId: text(form, 'id') });
  }
  return (
    (await creditAction(context, form, (id) => `/staff-accounts/${id}`)) ??
    fail('Something went wrong')
  );
}
