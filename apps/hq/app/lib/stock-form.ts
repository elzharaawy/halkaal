import {
  costUnitLabel,
  parseMajor,
  valueAtUnitCost,
  type OpeningStockInput,
  type StockBaseUnit,
} from '@tably/domain';
import { COUNT_UNIT, readQuantity } from './quantity';

type Read<T> = { ok: true; value: T } | { ok: false; error: string };
const wrong = (error: string) => ({ ok: false, error }) as const;

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

/** The fields both stock item forms send, but the unit and what only one of them has. */
export function readItemFields(form: FormData, base: StockBaseUnit) {
  const like = base === 'each' ? '12' : `5 ${costUnitLabel(base)}`;
  const par = readQuantity(text(form, 'par'), base, COUNT_UNIT[base]);
  if (par === null) return wrong(`The reorder level must be an amount, like ${like}`);
  const max = readQuantity(text(form, 'max'), base, COUNT_UNIT[base]);
  if (max === null || max === 0) return wrong(`The maximum stock must be an amount, like ${like}`);
  return {
    ok: true,
    value: {
      name: text(form, 'name'),
      sku: text(form, 'sku') || null,
      category: text(form, 'category'),
      // A new one is made with the item, by its name.
      ...(text(form, 'newCategory')
        ? { ownCategory: text(form, 'newCategory') }
        : { categoryId: text(form, 'categoryId') || null }),
      parMilli: par ?? null,
      maxMilli: max ?? null,
      area: text(form, 'area') || null,
      isPrepared: form.get('isPrepared') === 'on',
    },
  } as const;
}

/** Opening stock as typed: a quantity and what one kg / L / each cost, or neither. */
export function readOpening(
  form: FormData,
  base: StockBaseUnit,
): Read<OpeningStockInput | undefined> {
  const typed = text(form, 'openingQty');
  const cost = text(form, 'openingCost');
  const unit = costUnitLabel(base);
  const qty = readQuantity(typed, base, COUNT_UNIT[base]);
  if (qty === null) return wrong(`"${typed}" is not an amount of opening stock`);
  if (!qty)
    return cost
      ? wrong('Say how much opening stock there is, or leave its cost blank')
      : { ok: true, value: undefined };
  if (!cost) return wrong(`Say what the opening stock cost per ${unit}, or 0 if it was free`);
  const minor = parseMajor(cost);
  if (minor === null || minor < 0) return wrong(`"${cost}" is not a cost, like 18.40`);
  const locationId = text(form, 'openingLocationId');
  if (!locationId) return wrong('Choose where the opening stock is');
  return {
    ok: true,
    value: { locationId, qtyMilli: qty, valueMinor: valueAtUnitCost(qty, minor, base) },
  };
}
