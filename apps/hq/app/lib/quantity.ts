import { parseQuantity, type StockBaseUnit } from '@tably/domain';

/**
 * A quantity typed in a form ("1.5 kg", "2 lb", "500") as milli base units. '' is `undefined` (not given);
 * text that is not a quantity of that unit is `null`.
 */
export function readQuantity(
  text: string,
  base: StockBaseUnit,
  defaultUnit?: string,
): number | null | undefined {
  const t = text.trim();
  if (t === '') return undefined;
  const v = parseQuantity(t, base, defaultUnit);
  if (v === null || v < 0n || v > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(v);
}

export const CATEGORY_LABEL = {
  food: 'Food',
  beverage: 'Beverage',
  packaging: 'Packaging',
} as const;
export const UNIT_LABEL = { g: 'grams', ml: 'millilitres', each: 'each' } as const;

/** What a bare number means when counting: kilograms, litres or each (the unit shelves are read in). */
export const COUNT_UNIT = { g: 'kg', ml: 'l', each: 'each' } as const;
