import type { PosMenu } from '@tably/domain';

export type PosItem = PosMenu['categories'][number]['items'][number];
export type PosGroup = PosItem['modifierGroups'][number];

/** Why the chosen options are not valid for a group, or null when they are. */
export function groupProblem(group: PosGroup, chosen: ReadonlySet<string>): string | null {
  const n = group.options.filter((o) => chosen.has(o.id)).length;
  if (n < group.minSelect)
    return group.minSelect === 1
      ? `Choose one for ${group.name}`
      : `Choose at least ${group.minSelect} for ${group.name}`;
  if (n > group.maxSelect) return `Choose at most ${group.maxSelect} for ${group.name}`;
  return null;
}

export function firstProblem(item: PosItem, chosen: ReadonlySet<string>): string | null {
  for (const g of item.modifierGroups) {
    const p = groupProblem(g, chosen);
    if (p) return p;
  }
  return null;
}

/** Unit price with the chosen options (the server recomputes it; this is for display). */
export function unitPrice(item: PosItem, chosen: ReadonlySet<string>): number {
  let total = item.priceMinor;
  for (const g of item.modifierGroups)
    for (const o of g.options) if (chosen.has(o.id)) total += o.priceDeltaMinor;
  return total;
}

/** Toggle an option: radio behaviour when the group allows one choice, otherwise up to the maximum. */
export function toggleOption(
  group: PosGroup,
  chosen: ReadonlySet<string>,
  optionId: string,
): Set<string> {
  const next = new Set(chosen);
  if (next.has(optionId)) {
    next.delete(optionId);
    return next;
  }
  if (group.maxSelect === 1) {
    for (const o of group.options) next.delete(o.id);
  } else if (group.options.filter((o) => next.has(o.id)).length >= group.maxSelect) {
    return next; // already at the maximum
  }
  next.add(optionId);
  return next;
}

export const formatGbp = (minor: number) =>
  `${minor < 0 ? '-' : ''}£${(Math.abs(minor) / 100).toFixed(2)}`;
