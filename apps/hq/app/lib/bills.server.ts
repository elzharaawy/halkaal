import type { StockItem } from '@tably/domain';
import { fail, type ActionResult } from '../components/bits';
import { api, type Ctx } from './api.server';
import { parseMajor } from './money';
import { COUNT_UNIT, readQuantity } from './quantity';

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

/** The Pay and Credit note dialogs of a bill (`components/bill-dialogs.tsx`), from the list or the bill's own page. */
export async function settleBill(context: Ctx, form: FormData): Promise<ActionResult> {
  const kind = text(form, 'kind');
  const amount = parseMajor(text(form, 'amount'));
  if (amount === null || amount <= 0) return fail('Enter an amount like 45.00');
  const done = (r: Awaited<ReturnType<typeof api>>): ActionResult =>
    r.ok ? { ok: true } : fail(r.error?.message ?? 'Something went wrong');
  if (kind === 'pay')
    return done(
      await api(context, `/supplier-bills/${text(form, 'billId')}/payments`, {
        method: 'POST',
        body: {
          id: text(form, 'id'),
          method: text(form, 'method') === 'cash' ? 'cash' : 'bank',
          amountMinor: amount,
          reference: text(form, 'reference') || null,
        },
      }),
    );
  if (kind === 'credit') {
    if (!text(form, 'reason')) return fail('Say what the credit note is for');
    const base = (text(form, 'baseUnit') || 'g') as StockItem['baseUnit'];
    const back = text(form, 'quantity');
    const qty = back ? readQuantity(back, base, COUNT_UNIT[base]) : 0;
    if (qty === null || qty === undefined)
      return fail(`"${back}" is not a quantity, like 5 ${COUNT_UNIT[base]}`);
    return done(
      await api(context, `/supplier-bills/${text(form, 'billId')}/credits`, {
        method: 'POST',
        body: {
          id: text(form, 'id'),
          amountMinor: amount,
          reason: text(form, 'reason'),
          creditNumber: text(form, 'creditNumber') || null,
          stockItemId: text(form, 'stockItemId') || null,
          qtyMilli: qty,
          billLineId: text(form, 'billLineId') || null,
          placeId: text(form, 'placeId') || null,
        },
      }),
    );
  }
  return fail('Unknown action');
}
