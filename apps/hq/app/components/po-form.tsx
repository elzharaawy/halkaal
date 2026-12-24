import type { PurchaseOrder, StockItem, Supplier } from '@tably/domain';
import { Button, Input, cn } from '@tably/ui';
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Form, Link, useNavigation } from 'react-router';
import { Field, FormError } from './bits';
import { formatMoney, parseMajor, toMajor } from '../lib/money';
import { readUnits, unitsText } from '../lib/purchasing';

export const selectClass =
  'h-4.5 w-full rounded-md border bg-surface px-1.5 text-body text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary';

interface Row {
  key: number;
  stockItemId: string;
  unitId: string;
  qty: string;
  price: string;
}

/** The draft of a purchase order: supplier, date, notes, estimated tax and delivery, and its lines. */
export function PurchaseOrderForm({
  items,
  suppliers,
  order,
  startWith,
  error,
}: {
  items: StockItem[];
  suppliers: Supplier[];
  order?: PurchaseOrder;
  /** A new order's first line: this item, enough whole units of it to cover what is missing. */
  startWith?: { stockItemId: string; needMilli: number };
  error?: string | null;
}) {
  const navigation = useNavigation();
  const buyable = suppliers.filter((s) => s.isActive && !s.expenseOnly);
  const stockItems = items.filter((i) => i.isActive && !i.isPrepared && i.units.length > 0);
  const [supplierId, setSupplierId] = useState(
    order?.supplierId ??
      buyable.find((s) => s.items.some((i) => i.stockItemId === startWith?.stockItemId))?.id ??
      buyable[0]?.id ??
      '',
  );
  const supplier = buyable.find((s) => s.id === supplierId);
  const [next, setNext] = useState(100);
  /** A line for an item, in the unit the supplier sells it in, at its last price. */
  const lineFor = (key: number, pick: StockItem, needMilli = 0): Row => {
    const sold = supplier?.items.filter((i) => i.stockItemId === pick.id) ?? [];
    const unit =
      pick.units.find((u) => sold.some((i) => i.unitId === u.id)) ??
      pick.units.find((u) => u.isDefault) ??
      pick.units[0]!;
    const price = sold.find((i) => i.unitId === unit.id)?.priceMinor;
    return {
      key,
      stockItemId: pick.id,
      unitId: unit.id,
      qty: String(Math.max(1, Math.ceil(needMilli / unit.factorMilli))),
      price: price != null ? toMajor(price) : '',
    };
  };
  const wanted = stockItems.find((i) => i.id === startWith?.stockItemId);
  const [rows, setRows] = useState<Row[]>(
    order
      ? order.lines.map((l, i) => ({
          key: i,
          stockItemId: l.stockItemId,
          unitId: l.unitId,
          qty: unitsText(l.orderedMilli),
          price: toMajor(l.unitPriceMinor),
        }))
      : wanted
        ? [lineFor(0, wanted, startWith?.needMilli)]
        : [],
  );

  const lastPrice = (r: Row) =>
    supplier?.items.find((i) => i.stockItemId === r.stockItemId && i.unitId === r.unitId)
      ?.priceMinor ?? null;
  const update = (key: number, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const addRow = () => {
    // Items this supplier sells come first.
    const sold = new Set(supplier?.items.map((i) => i.stockItemId));
    const used = new Set(rows.map((r) => r.stockItemId));
    const pick =
      stockItems.find((i) => sold.has(i.id) && !used.has(i.id)) ??
      stockItems.find((i) => !used.has(i.id)) ??
      stockItems[0];
    if (!pick) return;
    setRows((rs) => [...rs, lineFor(next, pick)]);
    setNext(next + 1);
  };

  const parsed = rows.map((r) => {
    const qty = readUnits(r.qty);
    const price = r.price.trim() === '' ? lastPrice(r) : parseMajor(r.price);
    return { r, qty, price };
  });
  const goods = parsed.reduce((s, p) => {
    if (!p.qty || p.price == null) return s;
    return s + Number((BigInt(p.price) * BigInt(p.qty) + 500n) / 1000n);
  }, 0);

  const payload = JSON.stringify({
    supplierId,
    lines: parsed.map(({ r, qty, price }) => ({
      stockItemId: r.stockItemId,
      unitId: r.unitId,
      orderedMilli: qty,
      ...(price != null ? { unitPriceMinor: price } : {}),
    })),
  });
  const saving = navigation.state !== 'idle';

  return (
    <Form method="post" className="grid gap-3">
      <input type="hidden" name="payload" value={payload} />
      <div className="grid grid-cols-1 gap-2 md:grid-cols-4">
        <Field label="Supplier" htmlFor="po-supplier">
          <select
            id="po-supplier"
            className={selectClass}
            value={supplierId}
            onChange={(e) => setSupplierId(e.target.value)}
          >
            {buyable.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Expected" htmlFor="po-expected">
          <Input
            id="po-expected"
            name="expectedDate"
            type="date"
            defaultValue={order?.expectedDate ?? ''}
          />
        </Field>
        <Field label="Tax and delivery (estimate)" htmlFor="po-extra">
          <Input
            id="po-extra"
            name="extra"
            inputMode="decimal"
            placeholder="0.00"
            defaultValue={order && order.extraMinor > 0 ? toMajor(order.extraMinor) : ''}
          />
        </Field>
        <Field label="Notes to supplier" htmlFor="po-notes">
          <Input id="po-notes" name="notes" defaultValue={order?.notes ?? ''} />
        </Field>
      </div>

      <div className="overflow-hidden rounded-lg border bg-surface">
        <table className="w-full text-body">
          <thead className="bg-muted text-left text-body-sm text-muted-foreground">
            <tr>
              <th className="px-2 py-1">Stock item</th>
              <th className="px-2 py-1">Unit</th>
              <th className="w-12 px-2 py-1 text-right">Quantity</th>
              <th className="w-16 px-2 py-1 text-right">Price each</th>
              <th className="w-16 px-2 py-1 text-right">Line total</th>
              <th className="w-5" />
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-2 py-3 text-center text-muted-foreground">
                  No lines yet. Add what you want to order.
                </td>
              </tr>
            ) : null}
            {parsed.map(({ r, qty, price }) => {
              const item = stockItems.find((i) => i.id === r.stockItemId);
              const total =
                qty && price != null ? Number((BigInt(price) * BigInt(qty) + 500n) / 1000n) : null;
              return (
                <tr key={r.key} className="border-t">
                  <td className="px-2 py-1">
                    <select
                      aria-label="Stock item"
                      className={selectClass}
                      value={r.stockItemId}
                      onChange={(e) => {
                        const it = stockItems.find((i) => i.id === e.target.value)!;
                        const unitId = (it.units.find((u) => u.isDefault) ?? it.units[0]!).id;
                        const known = supplier?.items.find(
                          (i) => i.stockItemId === it.id && i.unitId === unitId,
                        )?.priceMinor;
                        update(r.key, {
                          stockItemId: it.id,
                          unitId,
                          price: known != null ? toMajor(known) : '',
                        });
                      }}
                    >
                      {stockItems.map((i) => (
                        <option key={i.id} value={i.id}>
                          {i.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-2 py-1">
                    <select
                      aria-label="Unit"
                      className={selectClass}
                      value={r.unitId}
                      onChange={(e) => {
                        const known = supplier?.items.find(
                          (i) => i.stockItemId === r.stockItemId && i.unitId === e.target.value,
                        )?.priceMinor;
                        update(r.key, {
                          unitId: e.target.value,
                          price: known != null ? toMajor(known) : '',
                        });
                      }}
                    >
                      {item?.units.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-2 py-1">
                    <Input
                      aria-label="Quantity"
                      inputMode="decimal"
                      className={cn('text-right', qty === null && 'border-danger')}
                      value={r.qty}
                      onChange={(e) => update(r.key, { qty: e.target.value })}
                    />
                  </td>
                  <td className="px-2 py-1">
                    <Input
                      aria-label="Price each"
                      inputMode="decimal"
                      className={cn('text-right', price === null && 'border-danger')}
                      placeholder={lastPrice(r) != null ? toMajor(lastPrice(r)!) : '0.00'}
                      value={r.price}
                      onChange={(e) => update(r.key, { price: e.target.value })}
                    />
                  </td>
                  <td className="px-2 py-1 text-right tabular-nums">
                    {total != null ? formatMoney(total) : '—'}
                  </td>
                  <td className="px-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label="Remove line"
                      onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
                    >
                      <Trash2 aria-hidden />
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button type="button" variant="outline" onClick={addRow} disabled={stockItems.length === 0}>
          <Plus aria-hidden /> Add line
        </Button>
        <p className="text-body text-muted-foreground">
          Goods{' '}
          <span className="font-semibold text-foreground tabular-nums">{formatMoney(goods)}</span>
        </p>
      </div>
      <FormError message={error} />
      <div className="flex justify-end gap-1">
        <Button asChild variant="outline">
          <Link to={order ? `/purchasing/${order.id}` : '/purchasing'}>Cancel</Link>
        </Button>
        <Button
          type="submit"
          disabled={
            saving || rows.length === 0 || parsed.some((p) => p.qty === null || p.price === null)
          }
        >
          {saving ? 'Saving…' : 'Save draft'}
        </Button>
      </div>
    </Form>
  );
}
