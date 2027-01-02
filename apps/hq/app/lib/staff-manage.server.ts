import { fail, type ActionResult } from '../components/bits';
import { api, type Ctx } from './api.server';

const ALL_LOCATIONS = 'all';
const place = (v: string) => (v === ALL_LOCATIONS ? null : v);
const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

/** Shared server action handler for creating/updating/resetting PIN/unlocking staff. */
export async function handleStaffAction(request: Request, context: Ctx): Promise<ActionResult> {
  const form = await request.formData();
  const intent = text(form, 'intent');
  const id = text(form, 'id');
  let result;
  switch (intent) {
    case 'create':
      result = await api(context, '/staff', {
        method: 'POST',
        body: {
          displayName: text(form, 'displayName'),
          roleKey: text(form, 'roleKey'),
          locationId: place(text(form, 'locationId')),
          pin: text(form, 'pin') || undefined,
          email: text(form, 'email') || undefined,
          password: text(form, 'password') || undefined,
        },
      });
      break;
    case 'update':
      result = await api(context, `/staff/${id}`, {
        method: 'PATCH',
        body: {
          displayName: text(form, 'displayName'),
          roleKey: text(form, 'roleKey'),
          ...(form.has('locationId') ? { locationId: place(text(form, 'locationId')) } : {}),
          isActive: form.get('isActive') === 'on',
        },
      });
      break;
    case 'reset-pin':
      result = await api(context, `/staff/${id}/reset-pin`, {
        method: 'POST',
        body: { pin: text(form, 'pin') },
      });
      break;
    case 'unlock':
      result = await api(context, `/staff/${id}/unlock`, { method: 'POST' });
      break;
    default:
      return fail('Unknown action');
  }
  return result.ok ? { ok: true } : fail(result.error?.message ?? 'Something went wrong');
}
