/**
 * Stock quantities: integer thousandths ("milli") of a base unit (`g`, `ml` or `each`), never floats.
 * 1 500 g of flour is 1_500_000. US customary units (lb, oz, gal, ...) are only for typing and showing: they are
 * converted to base units on the way in and stored as base units (docs/phase-4-plan.md §4, decision 6).
 */

export const STOCK_BASE_UNITS = ['g', 'ml', 'each'] as const;
export type StockBaseUnit = (typeof STOCK_BASE_UNITS)[number];

export const STOCK_CATEGORIES = ['food', 'beverage', 'packaging'] as const;
export type StockCategory = (typeof STOCK_CATEGORIES)[number];

/** What moved stock (docs/phase-4-plan.md §6). Quantities and values on a movement are signed. */
export const STOCK_MOVEMENT_KINDS = [
  'opening',
  'receipt',
  'sale',
  'waste',
  'count_gain',
  'count_loss',
  'transfer_in',
  'transfer_out',
  'return',
  'correction',
  'supplier_credit',
  // from one storage place of a venue to another: quantity only
  'place_out',
  'place_in',
  // value only, when a method other than Recipe books the cost: into a kitchen (Simple), a full count (Audit), a change of method
  'to_kitchen',
  'audit_cost',
  'method_change',
] as const;
export type StockMovementKind = (typeof STOCK_MOVEMENT_KINDS)[number];

export const STOCK_COUNT_KINDS = ['first', 'regular'] as const;
export type StockCountKind = (typeof STOCK_COUNT_KINDS)[number];
export const STOCK_COUNT_STATUSES = ['open', 'counted', 'posted', 'cancelled'] as const;
export type StockCountStatus = (typeof STOCK_COUNT_STATUSES)[number];

/** Largest quantity a single field may hold (a sanity cap: 1 000 000 base units). */
export const MAX_QTY_MILLI = 1_000_000_000;

/** How many base units (as an exact ratio) one typed unit is. */
const UNITS: Record<string, { base: StockBaseUnit; num: bigint; den: bigint }> = {
  g: { base: 'g', num: 1n, den: 1n },
  gram: { base: 'g', num: 1n, den: 1n },
  grams: { base: 'g', num: 1n, den: 1n },
  kg: { base: 'g', num: 1000n, den: 1n },
  oz: { base: 'g', num: 28_349_523_125n, den: 1_000_000_000n },
  lb: { base: 'g', num: 45_359_237n, den: 100_000n },
  lbs: { base: 'g', num: 45_359_237n, den: 100_000n },
  ml: { base: 'ml', num: 1n, den: 1n },
  l: { base: 'ml', num: 1000n, den: 1n },
  cl: { base: 'ml', num: 10n, den: 1n },
  floz: { base: 'ml', num: 295_735_295_625n, den: 10_000_000_000n },
  pt: { base: 'ml', num: 473_176_473n, den: 1_000_000n },
  qt: { base: 'ml', num: 946_352_946n, den: 1_000_000n },
  gal: { base: 'ml', num: 3_785_411_784n, den: 1_000_000n },
  each: { base: 'each', num: 1n, den: 1n },
  ea: { base: 'each', num: 1n, den: 1n },
  pc: { base: 'each', num: 1n, den: 1n },
};

/** Divide two bigints, rounding half to even. */
export function divRoundHalfEven(num: bigint, den: bigint): bigint {
  if (den === 0n) throw new RangeError('Division by zero');
  const sign = num < 0n !== den < 0n ? -1n : 1n;
  const n = num < 0n ? -num : num;
  const d = den < 0n ? -den : den;
  const q = n / d;
  const r = n % d;
  const twice = r * 2n;
  const up = twice > d || (twice === d && q % 2n === 1n);
  return sign * (up ? q + 1n : q);
}

const QTY = /^\s*(-?)(\d+(?:[.,]\d+)?|[.,]\d+)\s*([a-zA-Z. ]*?)\s*$/;

/**
 * Read a quantity typed by a person ("1.5 kg", "2 lb", "500", "3 fl oz") into milli base units.
 * With no unit written, `defaultUnit` (a base unit or any known unit) is assumed. Returns null when the text is not a
 * quantity or its unit does not fit the item's base unit (pounds for a liquid, say).
 */
export function parseQuantity(
  text: string,
  base: StockBaseUnit,
  defaultUnit: string = base,
): bigint | null {
  const m = QTY.exec(text);
  if (!m) return null;
  const unitText = (m[3] ?? '').toLowerCase().replace(/[.\s]/g, '') || defaultUnit.toLowerCase();
  const unit = UNITS[unitText];
  if (!unit || unit.base !== base) return null;
  const digits = (m[2] ?? '').replace(',', '.');
  const [whole = '0', fraction = ''] = digits.split('.');
  // value = whole.fraction exactly, as an integer over 10^fraction.length
  const scale = 10n ** BigInt(fraction.length);
  const scaled = BigInt(whole || '0') * scale + BigInt(fraction || '0');
  const milli = divRoundHalfEven(scaled * 1000n * unit.num, scale * unit.den);
  return m[1] ? -milli : milli;
}

const trimZeros = (s: string) => (s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s);

/** milli → "1.5" style decimal text, at most 3 decimals, no trailing zeros. */
export function milliToDecimal(milli: number | bigint): string {
  const v = BigInt(milli);
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const text = `${abs / 1000n}.${String(abs % 1000n).padStart(3, '0')}`;
  const out = trimZeros(text);
  return neg && out !== '0' ? `-${out}` : out;
}

/**
 * Show a quantity the way a kitchen reads it: grams over 1 000 as kilograms ("1.8 kg", "6.0 kg"), millilitres over
 * 1 000 as litres, otherwise the base unit; `each` is a plain count.
 */
export function formatQuantity(milli: number | bigint, base: StockBaseUnit): string {
  const v = BigInt(milli);
  const abs = v < 0n ? -v : v;
  if (base === 'each') return `${milliToDecimal(v)} each`;
  const big = abs >= 1_000_000n;
  const unit = base === 'g' ? (big ? 'kg' : 'g') : big ? 'L' : 'ml';
  if (!big) return `${milliToDecimal(v)} ${unit}`;
  // kilograms and litres: one decimal at least ("6.0 kg"), up to three
  const dec = milliToDecimal(divRoundHalfEven(v, 1000n));
  const text = dec.includes('.') ? dec : `${dec}.0`;
  return `${text} ${unit}`;
}

/**
 * Convert purchase units to base milli: 2 cases of a unit that is 9 000 ml (factorMilli 9_000_000) = 18 000 ml.
 * `count` may have up to 3 decimals (given as milli of a unit, i.e. 1.5 cases = 1500).
 */
export function purchaseToBaseMilli(countMilli: number, factorMilli: number): number {
  const v = divRoundHalfEven(BigInt(countMilli) * BigInt(factorMilli), 1000n);
  if (v > BigInt(Number.MAX_SAFE_INTEGER) || v < -BigInt(Number.MAX_SAFE_INTEGER))
    throw new RangeError('Quantity is too large');
  return Number(v);
}

/** The inventory account each stock category posts to, and the cost-of-sales account its sales post to. */
export const INVENTORY_ACCOUNT: Record<StockCategory, string> = {
  food: '1200',
  beverage: '1210',
  packaging: '1220',
};
export const COST_OF_SALES_ACCOUNT: Record<StockCategory, string> = {
  food: '5000',
  beverage: '5010',
  packaging: '5020',
};

/**
 * Costs are quoted per kilogram, litre or each: milli base units in one of them (1 kg = 1 000 000 milli-grams).
 * Per-unit costs are for typing and showing; stock keeps totals in cents.
 */
export const costUnitMilli = (base: StockBaseUnit): number => (base === 'each' ? 1_000 : 1_000_000);
/** What the cost is quoted per, for labels: "kg", "L" or "each". */
export const costUnitLabel = (base: StockBaseUnit): string =>
  base === 'g' ? 'kg' : base === 'ml' ? 'L' : 'each';

/** Total value of a quantity at a cost per kg / L / each (cents), half-even: 1.8 kg at $18.40 = $33.12. */
export function valueAtUnitCost(
  qtyMilli: number,
  unitCostMinor: number,
  base: StockBaseUnit,
): number {
  return Number(
    divRoundHalfEven(BigInt(qtyMilli) * BigInt(unitCostMinor), BigInt(costUnitMilli(base))),
  );
}

/** The average cost in cents per kg / L / each of what a level holds, or null when it holds nothing. */
export function unitCostOf(
  qtyMilli: number,
  valueMinor: number,
  base: StockBaseUnit,
): number | null {
  if (qtyMilli <= 0) return null;
  return Number(
    divRoundHalfEven(BigInt(valueMinor) * BigInt(costUnitMilli(base)), BigInt(qtyMilli)),
  );
}
