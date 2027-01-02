import { type OrderLineModifier, type PosMenu } from '@tably/domain';
import { badRequest } from './errors';

export type PosMenuItem = PosMenu['categories'][number]['items'][number];

/** The item on the location's POS menu, or ITEM_UNAVAILABLE (archived, 86'd or never there). */
export function findMenuItem(menu: PosMenu, menuItemId: string): PosMenuItem {
  const item = menu.categories.flatMap((c) => c.items).find((i) => i.id === menuItemId);
  if (!item) throw badRequest('ITEM_UNAVAILABLE', 'That item is not on the menu here');
  return item;
}

/** Whether an item is in a category marked as alcohol, as its line will remember. */
export const isAlcohol = (menu: PosMenu, menuItemId: string): boolean =>
  menu.categories.some((c) => c.alcohol && c.items.some((i) => i.id === menuItemId));

/**
 * Price a line from the menu, never from the client: checks each modifier group's min/max, that every
 * chosen option belongs to the item, and returns the unit price (before tax) and modifier snapshots.
 */
export function priceLine(
  item: PosMenuItem,
  modifierOptionIds: readonly string[],
): { unitPriceMinor: number; modifiers: OrderLineModifier[] } {
  const chosen = [...new Set(modifierOptionIds)];
  const modifiers: OrderLineModifier[] = [];
  for (const group of item.modifierGroups) {
    const inGroup = group.options.filter((o) => chosen.includes(o.id));
    if (inGroup.length < group.minSelect || inGroup.length > group.maxSelect) {
      throw badRequest(
        'MODIFIER_RULE',
        group.minSelect === group.maxSelect
          ? `Choose ${group.minSelect} for ${group.name}`
          : `Choose ${group.minSelect} to ${group.maxSelect} for ${group.name}`,
      );
    }
    for (const o of inGroup)
      modifiers.push({
        optionId: o.id,
        groupName: group.name,
        name: o.name,
        priceDeltaMinor: o.priceDeltaMinor,
      });
  }
  if (modifiers.length !== chosen.length)
    throw badRequest('MODIFIER_RULE', 'One of the chosen options does not belong to this item');
  const unitPriceMinor = item.priceMinor + modifiers.reduce((s, m) => s + m.priceDeltaMinor, 0);
  if (unitPriceMinor < 0) throw badRequest('MODIFIER_RULE', 'The item price cannot be negative');
  return { unitPriceMinor, modifiers };
}
