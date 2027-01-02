import {
  cartLineSchema,
  MAX_BASKET_LINES,
  MAX_LINE_QUANTITY,
  type CartLine,
  type PublicMenu,
} from '@tably/domain';

/**
 * The guest's basket (phase 7 slice 4): kept in this browser only (no cookie, no account), per storefront. The
 * server prices it on every change; the amounts shown here before its answer are an estimate from the menu.
 */
export type BasketLine = CartLine & { modifierOptionIds: string[] };

const storedSchema = cartLineSchema.array().max(MAX_BASKET_LINES);
const storageKey = (slug: string) => `tably-basket:${slug}`;

const sameLine = (a: BasketLine, b: BasketLine) =>
  a.menuItemId === b.menuItemId &&
  (a.note ?? '') === (b.note ?? '') &&
  [...a.modifierOptionIds].sort().join() === [...b.modifierOptionIds].sort().join();

/** Adds a line, or more of the same item with the same choices and note (capped at the most of one line). */
export function addLine(lines: readonly BasketLine[], line: BasketLine): BasketLine[] {
  const i = lines.findIndex((l) => sameLine(l, line));
  if (i === -1) return lines.length >= MAX_BASKET_LINES ? [...lines] : [...lines, line];
  return lines.map((l, n) =>
    n === i ? { ...l, quantity: Math.min(MAX_LINE_QUANTITY, l.quantity + line.quantity) } : l,
  );
}

/** Changes a line's quantity; 0 takes it out. */
export function setQuantity(
  lines: readonly BasketLine[],
  index: number,
  quantity: number,
): BasketLine[] {
  if (quantity <= 0) return lines.filter((_, n) => n !== index);
  return lines.map((l, n) =>
    n === index ? { ...l, quantity: Math.min(MAX_LINE_QUANTITY, quantity) } : l,
  );
}

/** Price of one line from the public menu (before tax), or null when the item is no longer on it. */
export function estimateLine(menu: PublicMenu, line: BasketLine): number | null {
  const item = menu.categories.flatMap((c) => c.items).find((i) => i.id === line.menuItemId);
  if (!item) return null;
  const options = item.modifierGroups.flatMap((g) => g.options);
  const extra = line.modifierOptionIds.reduce(
    (s, id) => s + (options.find((o) => o.id === id)?.priceDeltaMinor ?? 0),
    0,
  );
  return (item.priceMinor + extra) * line.quantity;
}

/** The stored basket, or an empty one when there is none or it does not read back as one. */
export function loadBasket(storage: Pick<Storage, 'getItem'>, slug: string): BasketLine[] {
  try {
    const parsed = storedSchema.safeParse(JSON.parse(storage.getItem(storageKey(slug)) ?? '[]'));
    return parsed.success ? (parsed.data as BasketLine[]) : [];
  } catch {
    return [];
  }
}

export function saveBasket(
  storage: Pick<Storage, 'setItem' | 'removeItem'>,
  slug: string,
  lines: readonly BasketLine[],
) {
  if (lines.length === 0) storage.removeItem(storageKey(slug));
  else storage.setItem(storageKey(slug), JSON.stringify(lines));
}

/** Whether the guest's choices fit each modifier group's minimum and maximum. */
export function choicesFit(
  groups: PublicMenu['categories'][number]['items'][number]['modifierGroups'],
  chosen: readonly string[],
): boolean {
  return groups.every((g) => {
    const n = g.options.filter((o) => chosen.includes(o.id)).length;
    return n >= g.minSelect && n <= g.maxSelect;
  });
}
