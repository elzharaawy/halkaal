import { divRoundHalfEven } from '@tably/domain';
import { badRequest, conflict } from './errors';
import type { StockLevel } from './level';

/*
 * Recipes (docs/phase-4-plan.md §5): what one sale uses, with sub-recipes expanded, yields and waste applied, and what
 * it costs. Quantities stay exact fractions until the very end, so a long chain of sub-recipes rounds once per stock
 * item and never loses or invents a gram.
 */

/** Waste and other ratios are parts per million: 50 000 = 5%. */
export const PPM = 1_000_000;
/** The most a line may waste (90%); more is a typing slip. */
export const MAX_WASTE_PPM = 900_000;
/** How deep sub-recipes may nest (a sauce in a filling in a pasta is depth 2). */
export const MAX_RECIPE_DEPTH = 5;
/** One portion, in milli: a menu item's recipe describes `yieldMilli` portions (usually 1 000 = one). */
export const ONE_PORTION = 1_000;

export interface RecipeLine {
  readonly stockItemId: string;
  /** How much of the item the recipe uses, milli base units, before waste. */
  readonly qtyMilli: number;
  /** Trimmed or lost on top of `qtyMilli`, ppm: 125 g at 3% takes 128.75 g. */
  readonly wastePpm: number;
}

export interface Recipe {
  /**
   * What the lines make, in milli: portions for a menu item or modifier option (1 000 = one portion), base units of
   * the prepared item for a sub-recipe (a dough batch of 20 balls = 20 000).
   */
  readonly yieldMilli: number;
  readonly lines: readonly RecipeLine[];
}

/** The recipe of a prepared stock item, or null when it has none (it is then used as it is). */
export type SubRecipeLookup = (stockItemId: string) => Recipe | null;

export interface RecipePart {
  readonly recipe: Recipe;
  /** How much of the recipe's output, milli: 2 portions = 2 000; for a sub-recipe, base units of its item. */
  readonly quantityMilli: number;
  /** Set when the recipe is a prepared item's own, so a line using that item is caught as a cycle. */
  readonly stockItemId?: string;
}

export interface Usage {
  readonly stockItemId: string;
  readonly qtyMilli: number;
}

// ─── exact fractions ─────────────────────────────────────────────────────────

interface Frac {
  n: bigint;
  d: bigint;
}
const gcd = (a: bigint, b: bigint): bigint => {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y) [x, y] = [y, x % y];
  return x || 1n;
};
const frac = (n: bigint, d: bigint): Frac => {
  const g = gcd(n, d);
  return { n: n / g, d: d / g };
};
const addF = (a: Frac, b: Frac): Frac => frac(a.n * b.d + b.n * a.d, a.d * b.d);
const mulF = (a: Frac, n: bigint, d: bigint): Frac => frac(a.n * n, a.d * d);
const ZERO: Frac = { n: 0n, d: 1n };
const round = (f: Frac): number => {
  const v = divRoundHalfEven(f.n, f.d);
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw badRequest('TOO_LARGE', 'Quantity is too large');
  return Number(v);
};

// ─── checks ──────────────────────────────────────────────────────────────────

/** Refuse a recipe that cannot be right: no yield, a line of nothing, too much waste, the same item twice. */
export function validateRecipe(recipe: Recipe): void {
  if (!Number.isSafeInteger(recipe.yieldMilli) || recipe.yieldMilli <= 0)
    throw badRequest('INVALID_YIELD', 'A recipe must make something');
  const seen = new Set<string>();
  for (const l of recipe.lines) {
    if (!Number.isSafeInteger(l.qtyMilli) || l.qtyMilli <= 0)
      throw badRequest('INVALID_QUANTITY', 'Every ingredient needs a quantity above zero');
    if (!Number.isSafeInteger(l.wastePpm) || l.wastePpm < 0 || l.wastePpm > MAX_WASTE_PPM)
      throw badRequest('INVALID_WASTE', 'Waste must be between 0% and 90%');
    if (seen.has(l.stockItemId))
      throw badRequest(
        'DUPLICATE_INGREDIENT',
        'An ingredient is listed twice: add the quantities up',
      );
    seen.add(l.stockItemId);
  }
}

// ─── explode ─────────────────────────────────────────────────────────────────

function walk(
  recipe: Recipe,
  quantity: Frac,
  lookup: SubRecipeLookup,
  path: readonly string[],
  add: (stockItemId: string, used: Frac, topLine: number) => void,
  topLine: number | null,
): void {
  recipe.lines.forEach((line, index) => {
    const used = mulF(
      quantity,
      BigInt(line.qtyMilli) * BigInt(PPM + line.wastePpm),
      BigInt(PPM) * BigInt(recipe.yieldMilli),
    );
    const top = topLine ?? index;
    if (path.includes(line.stockItemId))
      throw conflict('RECIPE_CYCLE', 'A prepared item cannot be made from itself');
    const sub = lookup(line.stockItemId);
    if (!sub) {
      add(line.stockItemId, used, top);
      return;
    }
    if (path.length >= MAX_RECIPE_DEPTH)
      throw conflict(
        'RECIPE_TOO_DEEP',
        `Prepared items may be nested ${MAX_RECIPE_DEPTH} deep at most`,
      );
    if (sub.yieldMilli <= 0) throw badRequest('INVALID_YIELD', 'A recipe must make something');
    walk(sub, used, lookup, [...path, line.stockItemId], add, top);
  });
}

function exact(parts: readonly RecipePart[], lookup: SubRecipeLookup): Map<string, Frac> {
  const out = new Map<string, Frac>();
  for (const part of parts) {
    if (!Number.isSafeInteger(part.quantityMilli) || part.quantityMilli < 0)
      throw badRequest('INVALID_QUANTITY', 'A sale needs a quantity of zero or more');
    if (part.recipe.yieldMilli <= 0)
      throw badRequest('INVALID_YIELD', 'A recipe must make something');
    walk(
      part.recipe,
      { n: BigInt(part.quantityMilli), d: 1n },
      lookup,
      part.stockItemId ? [part.stockItemId] : [],
      (id, used) => out.set(id, addF(out.get(id) ?? ZERO, used)),
      null,
    );
  }
  return out;
}

/**
 * The stock items (and how much of each, milli base units) that the given parts use: a sale line's menu item recipe
 * times its quantity, plus each chosen modifier option's recipe. Prepared items with a recipe are expanded into what
 * they are made of; yields and waste are applied exactly, and each item is rounded half-even once, at the end.
 * Items that round to nothing are left out. Throws `RECIPE_CYCLE` / `RECIPE_TOO_DEEP`.
 */
export function explode(parts: readonly RecipePart[], lookup: SubRecipeLookup): Usage[] {
  const out: Usage[] = [];
  for (const [stockItemId, f] of exact(parts, lookup)) {
    const qtyMilli = round(f);
    if (qtyMilli > 0) out.push({ stockItemId, qtyMilli });
  }
  return out;
}

/** Throws if saving `recipe` for prepared item `ownItemId` (when it is one) would make a cycle or nest too deep. */
export function checkNesting(recipe: Recipe, lookup: SubRecipeLookup, ownItemId?: string): void {
  validateRecipe(recipe);
  exact([{ recipe, quantityMilli: recipe.yieldMilli, stockItemId: ownItemId }], lookup);
}

// ─── cost ────────────────────────────────────────────────────────────────────

/** What an item costs: a level's quantity and value (the average cost), or null when unknown. */
export type CostLookup = (stockItemId: string) => StockLevel | null;

export interface LineCost {
  readonly stockItemId: string;
  /** Cents for this line at `quantityMilli` of the recipe; null when something in it has no cost. */
  readonly costMinor: number | null;
}

export interface RecipeCost {
  /** Cents for the lines that have a cost; `complete` says whether that is all of them. */
  readonly costMinor: number;
  readonly complete: boolean;
  readonly lines: readonly LineCost[];
  /** Stock items (after expanding prepared items) without a cost: reported, never guessed. */
  readonly missing: readonly string[];
}

/**
 * What `quantityMilli` of a recipe costs (one portion: `ONE_PORTION` for a menu item) at the given costs: each line's
 * usage, expanded through prepared items, times the average cost of what it uses. Lines are rounded for display; the
 * total is the exact sum rounded once.
 */
export function recipeCost(
  recipe: Recipe,
  quantityMilli: number,
  costOf: CostLookup,
  lookup: SubRecipeLookup,
): RecipeCost {
  const missing = new Set<string>();
  let total = ZERO;
  const lines = recipe.lines.map((line): LineCost => {
    const usage = exact(
      [{ recipe: { yieldMilli: recipe.yieldMilli, lines: [line] }, quantityMilli }],
      lookup,
    );
    let cost = ZERO;
    let known = true;
    for (const [id, used] of usage) {
      const level = costOf(id);
      if (!level || level.qtyMilli <= 0) {
        known = false;
        missing.add(id);
        continue;
      }
      cost = addF(cost, mulF(used, BigInt(level.valueMinor), BigInt(level.qtyMilli)));
    }
    if (known) total = addF(total, cost);
    return { stockItemId: line.stockItemId, costMinor: known ? round(cost) : null };
  });
  return {
    costMinor: round(total),
    complete: missing.size === 0,
    lines,
    missing: [...missing],
  };
}
