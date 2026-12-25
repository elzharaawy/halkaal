import { formatQuantity, type RecipeTargetKind, type StockBaseUnit } from '@tably/domain';

export const TARGET_LABEL: Record<RecipeTargetKind, string> = {
  menu_item: 'Menu item',
  modifier_option: 'Modifier option',
  stock_item: 'Prepared item',
};

export const recipePath = (kind: RecipeTargetKind, id: string) => `/recipes/${kind}/${id}`;

/** Waste in ppm as typed percent text: 30_000 -> "3". */
export const wasteText = (ppm: number) => String(Math.round(ppm / 100) / 100);

/** Typed waste percent ("3", "2.5", "") as ppm; null when it is not 0-90 with at most 2 decimals. */
export function readWaste(text: string): number | null {
  const t = text.trim().replace(/%$/, '').trim();
  if (t === '') return 0;
  const m = /^(\d{1,2})(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return null;
  const ppm = Number(m[1]) * 10_000 + Number((m[2] ?? '').padEnd(2, '0')) * 100;
  return ppm <= 900_000 ? ppm : null;
}

/** A share in ppm as "20.8%". */
export const shareText = (ppm: number) => `${(ppm / 10_000).toFixed(1)}%`;

/**
 * Cents a line costs (for display while editing): its quantity plus waste, at a unit cost given as the value of a
 * quantity. The server's figure, rounded once over exact fractions, is what saving shows.
 */
export function lineCostMinor(
  qtyMilli: number,
  wastePpm: number,
  cost: { qtyMilli: number; valueMinor: number } | undefined,
  portionsPerYield = 1,
): number | null {
  if (!cost || cost.qtyMilli <= 0) return null;
  return Math.round(
    ((qtyMilli * (1_000_000 + wastePpm)) / 1_000_000) *
      (cost.valueMinor / cost.qtyMilli) *
      portionsPerYield,
  );
}

/** "125 g", "1 each", "8 ml" for a recipe line. */
export const lineQuantity = (qtyMilli: number, base: StockBaseUnit) =>
  formatQuantity(qtyMilli, base);
