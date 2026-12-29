import { type AssetLine, type AssetRegister } from '@tably/domain';
import { fail, type ActionResult } from '../components/bits';
import { api, apiOrThrow, type Ctx } from './api.server';
import { send, text, undo } from './bank.server';
import { financeQuery } from './finance.server';
import { parseMajor } from './money';

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[0-9a-f-]{36}$/;

/** The register of fixed assets (`/finance/assets`): as of a day (`asOf`), of one venue (`location`) or all. */
export async function loadAssetRegister(request: Request, context: Ctx) {
  const f = await financeQuery(request, context);
  const asOf = f.query.get('asOf');
  const q = new URLSearchParams();
  if (asOf && ISO_DAY.test(asOf)) q.set('asOf', asOf);
  if (f.locationId !== 'all') q.set('locationId', f.locationId);
  const register = await apiOrThrow<AssetRegister>(
    context,
    `/businesses/${f.businessId}/fixed-assets?${q.toString()}`,
  );
  return {
    register,
    businessId: f.businessId,
    locationId: f.locationId,
    choices: f.choices,
    anchorId: f.anchorId,
  };
}

/** What the form to add one needs: the lines of the books it can stand for, on 1500 and on the expense accounts (`q`). */
export async function loadAssetForm(request: Request, context: Ctx) {
  const { register, businessId, anchorId } = await loadAssetRegister(request, context);
  const params = new URL(request.url).searchParams;
  const search = (params.get('q') ?? '').slice(0, 80);
  const lines = (on: 'equipment' | 'expense') =>
    apiOrThrow<{ lines: AssetLine[] }>(
      context,
      `/businesses/${businessId}/fixed-assets/lines?on=${on}${on === 'expense' && search ? `&q=${encodeURIComponent(search)}` : ''}`,
    );
  const [equipment, expense] = await Promise.all([lines('equipment'), lines('expense')]);
  return {
    register,
    businessId,
    anchorId,
    search,
    equipment: equipment.lines,
    expense: expense.lines,
    /** From the register or a supplier's bill: the line, and what it is. */
    start: {
      lineId: params.get('line'),
      name: (params.get('name') ?? '').slice(0, 80),
      cost: params.get('cost'),
    },
  };
}

/** The equipment on a supplier's bill that no asset stands for yet; null for people who do not keep the register. */
export async function billEquipment(context: Ctx, businessId: string, billId: string) {
  const r = await api<{ lines: AssetLine[] }>(
    context,
    `/businesses/${businessId}/fixed-assets/lines?on=equipment`,
  );
  return r.ok ? (r.data.lines.find((l) => l.billId === billId) ?? null) : null;
}

/** Everything the page of one asset can do. */
export async function assetAction(
  request: Request,
  context: Ctx,
  id: string,
): Promise<ActionResult> {
  if (!ID.test(id)) return fail('Something went wrong');
  const form = await request.formData();
  switch (text(form, 'intent')) {
    case 'undo':
      return undo(context, form);
    case 'edit':
      return send(
        context,
        `/fixed-assets/${id}`,
        { name: text(form, 'name'), kind: text(form, 'kind'), note: text(form, 'note') },
        'PATCH',
      );
    case 'dispose': {
      const kind = text(form, 'kind') === 'scrapped' ? 'scrapped' : 'sold';
      const paidMinor = kind === 'scrapped' ? 0 : parseMajor(text(form, 'paid') || '0');
      if (paidMinor === null || paidMinor < 0) return fail('Enter an amount like 5,000.00');
      return send(context, `/fixed-assets/${id}/disposals`, {
        id: text(form, 'id'),
        kind,
        entryDate: text(form, 'entryDate'),
        paidMinor,
        reason: text(form, 'reason'),
      });
    }
    default:
      return fail('Something went wrong');
  }
}
