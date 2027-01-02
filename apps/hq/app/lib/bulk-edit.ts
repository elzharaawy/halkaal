import {
  formatRate,
  money,
  multiply,
  type BulkMenuItem,
  type BusinessMenu,
  type MenuItem,
} from '@tably/domain';
import { formatMoney, parseMajor, toMajor } from './money';

/** A column of the bulk edit table; prices and availability have one per location. */
export type Column = 'base' | 'tax' | 'station' | `price:${string}` | `sale:${string}`;
/** What was typed or picked, by `cellKey`. A value equal to the saved one is no change. */
export type Edits = Readonly<Record<string, string>>;
export const cellKey = (itemId: string, column: Column) => `${itemId} ${column}`;

export interface Place {
  id: string;
  name: string;
}
const placeOf = (column: Column) => column.slice(column.indexOf(':') + 1);
const overrideAt = (item: MenuItem, column: Column) =>
  item.overrides.find((o) => o.locationId === placeOf(column));

/** What is saved now, as the cell shows it. An empty location price means the standard price. */
export function savedValue(item: MenuItem, column: Column): string {
  if (column === 'base') return toMajor(item.basePriceMinor);
  if (column === 'tax') return item.taxCategoryId;
  if (column === 'station') return item.stationId ?? '';
  const o = overrideAt(item, column);
  if (column.startsWith('sale:')) return (o?.isAvailable ?? true) ? 'yes' : 'no';
  return o?.priceMinor == null ? '' : toMajor(o.priceMinor);
}

const isPrice = (column: Column) => column === 'base' || column.startsWith('price:');

export interface CellState {
  value: string;
  changed: boolean;
  /** Not a price like 12.50: nothing can be saved until it is one. */
  invalid: boolean;
}
export function cellState(item: MenuItem, column: Column, edits: Edits): CellState {
  const saved = savedValue(item, column);
  const value = edits[cellKey(item.id, column)] ?? saved;
  if (!isPrice(column)) return { value, changed: value !== saved, invalid: false };
  const typed = value.trim();
  const minor = typed === '' ? null : parseMajor(typed);
  const invalid = typed === '' ? column === 'base' : minor === null || minor > 10_000_000;
  return {
    value,
    changed: invalid || minor !== (saved === '' ? null : parseMajor(saved)),
    invalid,
  };
}

/** One line of the preview: what it is now, and what it becomes. */
export interface PreviewRow {
  key: string;
  itemName: string;
  what: string;
  from: string;
  to: string;
  note: string | null;
}

export function columnLabel(column: Column, places: readonly Place[]): string {
  if (column === 'base') return 'Standard price';
  if (column === 'tax') return 'Tax';
  if (column === 'station') return 'Station';
  const place = places.find((p) => p.id === placeOf(column))?.name ?? 'Location';
  return `${column.startsWith('price:') ? 'Price' : 'On sale'} · ${place}`;
}

/** Everything changed: what to send, what to show before it is saved, and how many cells cannot be read. */
export function planOf(
  menu: Pick<BusinessMenu, 'items' | 'taxCategories' | 'stations'>,
  places: readonly Place[],
  edits: Edits,
): { items: BulkMenuItem[]; preview: PreviewRow[]; invalid: number } {
  const items: BulkMenuItem[] = [];
  const preview: PreviewRow[] = [];
  let invalid = 0;
  const columns: Column[] = [
    'base',
    ...places.map((p): Column => `price:${p.id}`),
    'tax',
    'station',
    ...places.map((p): Column => `sale:${p.id}`),
  ];
  const tax = (id: string) => {
    const t = menu.taxCategories.find((x) => x.id === id);
    return t ? `${t.name} ${formatRate(t.ratePpm)}` : '–';
  };
  const station = (id: string) => menu.stations.find((s) => s.id === id)?.name ?? 'No station';

  for (const item of menu.items) {
    const out: BulkMenuItem = { itemId: item.id };
    const locations = new Map<string, NonNullable<BulkMenuItem['locations']>[number]>();
    const at = (column: Column) => {
      const id = placeOf(column);
      const place = locations.get(id) ?? { locationId: id };
      locations.set(id, place);
      return place;
    };
    let touched = false;
    const base = cellState(item, 'base', edits);
    const newBase = base.invalid ? item.basePriceMinor : parseMajor(base.value)!;
    for (const column of columns) {
      const cell = cellState(item, column, edits);
      if (!cell.changed) continue;
      if (cell.invalid) {
        invalid++;
        continue;
      }
      touched = true;
      const saved = savedValue(item, column);
      const row = { key: cellKey(item.id, column), itemName: item.name, note: null };
      const what = columnLabel(column, places);
      if (column === 'base') {
        out.basePriceMinor = { from: item.basePriceMinor, to: newBase };
        const own = places.filter(
          (p) => cellState(item, `price:${p.id}`, edits).value.trim() !== '',
        );
        preview.push({
          ...row,
          what,
          from: formatMoney(item.basePriceMinor),
          to: formatMoney(newBase),
          note: own.length ? `Not at ${own.map((p) => p.name).join(', ')}: own price` : null,
        });
      } else if (column === 'tax') {
        out.taxCategoryId = { from: item.taxCategoryId, to: cell.value };
        preview.push({ ...row, what, from: tax(saved), to: tax(cell.value) });
      } else if (column === 'station') {
        out.stationId = { from: item.stationId, to: cell.value || null };
        preview.push({ ...row, what, from: station(saved), to: station(cell.value) });
      } else if (column.startsWith('sale:')) {
        at(column).isAvailable = { from: saved === 'yes', to: cell.value === 'yes' };
        const label = (v: string) => (v === 'yes' ? 'On sale' : 'Sold out');
        preview.push({ ...row, what, from: label(saved), to: label(cell.value) });
      } else {
        const from = overrideAt(item, column)?.priceMinor ?? null;
        const to = cell.value.trim() === '' ? null : parseMajor(cell.value)!;
        at(column).priceMinor = { from, to };
        const label = (minor: number | null, standard: number) =>
          minor === null ? `${formatMoney(standard)} (standard)` : formatMoney(minor);
        preview.push({
          ...row,
          what,
          from: label(from, item.basePriceMinor),
          to: label(to, newBase),
        });
      }
    }
    if (locations.size > 0) out.locations = [...locations.values()];
    if (touched) items.push(out);
  }
  return { items, preview, invalid };
}

/** "12.50" sets a price; "+5%", "-5%", "+0.50" and "-0.50" change it. Null: not one of these, or below zero. */
export function adjustPrice(currentMinor: number, rule: string): number | null {
  const m = /^([+-])\s*(.+?)\s*(%?)$/.exec(rule.trim());
  if (!m) return parseMajor(rule);
  const sign = m[1] === '+' ? 1 : -1;
  if (m[3]) {
    if (!/^\d{1,3}(\.\d{1,3})?$/.test(m[2]!)) return null;
    const next = multiply(money(currentMinor), 1 + (sign * Number(m[2])) / 100).amountMinor;
    return next < 0 ? null : next;
  }
  const by = parseMajor(m[2]!);
  if (by === null || currentMinor + sign * by < 0) return null;
  return currentMinor + sign * by;
}

/** Put `rule` (a price rule, or a value to pick) in one column of the chosen items. Null when a price does not work out. */
export function applyToMany(
  items: readonly MenuItem[],
  column: Column,
  rule: string,
  edits: Edits,
): Edits | null {
  const next: Record<string, string> = { ...edits };
  for (const item of items) {
    if (!isPrice(column)) {
      next[cellKey(item.id, column)] = rule;
      continue;
    }
    const base = parseMajor(cellState(item, 'base', edits).value) ?? item.basePriceMinor;
    const own = cellState(item, column, edits).value.trim();
    const price = adjustPrice(own === '' ? base : (parseMajor(own) ?? base), rule);
    if (price === null) return null;
    next[cellKey(item.id, column)] = toMajor(price);
  }
  return next;
}
