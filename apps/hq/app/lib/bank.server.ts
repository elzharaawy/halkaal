import { fail, type ActionResult } from '../components/bits';
import { api, type Ctx } from './api.server';

export const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

/** Send a change and answer it the way the dialogs read it. */
export async function send(
  context: Ctx,
  path: string,
  body?: unknown,
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE' = 'POST',
): Promise<ActionResult> {
  const r = await api(context, path, { method, ...(body === undefined ? {} : { body }) });
  return r.ok ? { ok: true } : fail(r.error?.message ?? 'Something went wrong');
}

/** `/card-settlements/:id` and the like: the only records an Undo form may name. */
const UNDO_PATH =
  /^\/(card-settlements|bank-deposits|tax-payments|tip-payouts|expenses|guest-credit-entries|credit-transfers|fixed-assets|asset-disposals)\/[0-9a-f-]{36}$/;

export async function undo(context: Ctx, form: FormData): Promise<ActionResult> {
  const path = text(form, 'path');
  if (!UNDO_PATH.test(path)) return fail('Something went wrong');
  const reason = text(form, 'reason');
  if (!reason) return fail('Say why');
  return send(context, `${path}/undo`, { reason });
}
