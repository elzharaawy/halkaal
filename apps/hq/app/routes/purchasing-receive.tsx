import {
  isPriceJump,
  lineTotalMinor,
  newId,
  priceChangePpm,
  type PurchaseOrder,
  type ReceiveGoodsResult,
  type StoragePlaces,
} from '@tably/domain';
import { Button, Input, StatusPill, cn } from '@tably/ui';
import { AlertTriangle, Lock, Minus, Plus } from 'lucide-react';
import { useState } from 'react';
import { Form, Link, redirect, useNavigation } from 'react-router';
import { FormError, PageHeader, PurchasingTabs } from '../components/bits';
import { PlaceField } from '../components/storage-places';
import { api, apiOrThrow } from '../lib/api.server';
import { formatMoney, parseMajor, toMajor } from '../lib/money';
import { PO_LABEL, PO_TONE, percentText, poNumber, readUnits, unitsText } from '../lib/purchasing';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/purchasing-receive';

export const meta: Route.MetaFunction = () => [{ title: 'Receive goods · Tably HQ' }];

export const handle: PageHandle = { section: 'Purchasing', title: 'Receive goods' };

export async function loader({ context, params }: Route.LoaderArgs) {
  const order = await apiOrThrow<PurchaseOrder>(context, `/purchase-orders/${params.id}`);
  if (order.status !== 'sent' && order.status !== 'part_received')
    throw redirect(`/purchasing/${order.id}`);
  const { places } = await apiOrThrow<StoragePlaces>(
    context,
    `/locations/${order.locationId}/storage-places`,
  );
  return { order, places, receiptId: newId() };
}

export async function action({ request, context, params }: Route.ActionArgs) {
  const form = await request.formData();
  let lines: unknown;
  try {
    lines = JSON.parse(String(form.get('lines') ?? '[]'));
  } catch {
    return { error: 'The delivery could not be read' };
  }
  const extraText = String(form.get('extra') ?? '').trim();
  const extra = extraText === '' ? 0 : parseMajor(extraText);
  if (extra === null) return { error: 'Tax and delivery is an amount like 14.20' };
  const result = await api<ReceiveGoodsResult>(context, `/purchase-orders/${params.id}/receive`, {
    method: 'POST',
    body: {
      id: String(form.get('id') ?? ''),
      lines,
      extraMinor: extra,
      invoiceNumber: String(form.get('invoice') ?? '').trim() || null,
      placeId: String(form.get('placeId') ?? '') || null,
      complete: form.get('complete') === 'on',
    },
  });
  if (!result.ok) return { error: result.error?.message ?? 'Something went wrong' };
  return redirect(`/purchasing/${params.id}`);
}

interface Row {
  poLineId: string;
  received: number;
  price: string;
}

export default function ReceiveGoods({ loaderData, actionData }: Route.ComponentProps) {
  const { order, places } = loaderData;
  const navigation = useNavigation();
  // The delivery's id, the first one the page was given: the page is read again after an error, and the same form sent
  // twice must be booked once.
  const [receiptId] = useState(loaderData.receiptId);
  const [rows, setRows] = useState<Row[]>(
    order.lines.map((l) => ({
      poLineId: l.id,
      received: Math.max(0, l.orderedMilli - l.receivedMilli),
      price: toMajor(l.unitPriceMinor),
    })),
  );
  const [extra, setExtra] = useState('');
  const [complete, setComplete] = useState(false);
  const update = (id: string, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r) => (r.poLineId === id ? { ...r, ...patch } : r)));

  const view = order.lines.map((l) => {
    const r = rows.find((x) => x.poLineId === l.id)!;
    const price = parseMajor(r.price);
    const previous = l.lastPriceMinor ?? l.unitPriceMinor;
    const change = price === null ? null : priceChangePpm(previous, price);
    const remaining = Math.max(0, l.orderedMilli - l.receivedMilli);
    return {
      l,
      r,
      price,
      change,
      jump: isPriceJump(change),
      previous,
      remaining,
      shortBy: r.received < remaining ? remaining - r.received : 0,
      total: price === null ? 0 : lineTotalMinor(price, r.received),
    };
  });
  const goods = view.reduce((s, v) => s + v.total, 0);
  const extraMinor = extra.trim() === '' ? 0 : parseMajor(extra);
  const total = goods + (extraMinor ?? 0);
  const jumps = view.filter((v) => v.jump && v.r.received > 0);
  const shorts = view.filter((v) => v.shortBy > 0);
  const checks = jumps.length + shorts.length;
  const invalid = view.some((v) => v.price === null) || extraMinor === null;
  const none = view.every((v) => v.r.received === 0);
  const saving = navigation.state !== 'idle';

  const lines = JSON.stringify(
    view.map((v) => ({
      poLineId: v.l.id,
      receivedMilli: v.r.received,
      unitPriceMinor: v.price ?? 0,
    })),
  );

  return (
    <>
      <PageHeader description={`${poNumber(order.number)} · ${order.supplierName}`} />
      <PurchasingTabs />
      <div className="flex flex-wrap items-center gap-1.5">
        <StatusPill tone={PO_TONE[order.status]}>{PO_LABEL[order.status]}</StatusPill>
        <p className="text-body text-muted-foreground">
          Count what is at the door. Anything you change here is what goes on the books.
        </p>
      </div>
      <Form method="post" className="grid gap-3">
        <input type="hidden" name="id" value={receiptId} />
        <input type="hidden" name="lines" value={lines} />
        <div className="overflow-hidden rounded-lg border bg-surface">
          <div className="grid grid-cols-[1fr_5rem_14rem_9rem] gap-2 bg-muted px-2.5 py-1 text-body-sm text-muted-foreground">
            <span>Stock item</span>
            <span className="text-right">To come</span>
            <span className="text-center">Received</span>
            <span className="text-right">Price on delivery note</span>
          </div>
          {view.map((v) => (
            <div
              key={v.l.id}
              className="grid grid-cols-[1fr_5rem_14rem_9rem] items-center gap-2 border-t px-2.5 py-1.5"
            >
              <div>
                <div className="font-medium">{v.l.itemName}</div>
                <div className="text-body-sm text-muted-foreground">{v.l.unitName}</div>
              </div>
              <div className="text-right tabular-nums">{unitsText(v.remaining)}</div>
              <div
                className={cn(
                  'flex items-center justify-center overflow-hidden rounded-lg border bg-muted',
                  v.shortBy > 0 && 'border-warning',
                )}
              >
                <button
                  type="button"
                  aria-label={`Fewer ${v.l.itemName}`}
                  className="h-6 w-6 text-title hover:bg-border"
                  onClick={() => update(v.l.id, { received: Math.max(0, v.r.received - 1000) })}
                >
                  <Minus aria-hidden className="mx-auto" />
                </button>
                <input
                  aria-label={`Received ${v.l.itemName}`}
                  inputMode="decimal"
                  className="h-6 w-8 bg-surface text-center text-title font-semibold tabular-nums"
                  value={unitsText(v.r.received)}
                  onChange={(e) => {
                    const m = readUnits(e.target.value);
                    if (m !== null) update(v.l.id, { received: m });
                  }}
                />
                <button
                  type="button"
                  aria-label={`More ${v.l.itemName}`}
                  className="h-6 w-6 text-title hover:bg-border"
                  onClick={() => update(v.l.id, { received: v.r.received + 1000 })}
                >
                  <Plus aria-hidden className="mx-auto" />
                </button>
              </div>
              <div className="grid justify-items-end gap-0.5">
                <div className="flex items-center gap-1">
                  {v.jump && v.change !== null ? (
                    <StatusPill tone="warning">{percentText(v.change)}</StatusPill>
                  ) : null}
                  <Input
                    aria-label={`Price of ${v.l.itemName}`}
                    inputMode="decimal"
                    className={cn(
                      'w-9 text-right',
                      v.price === null && 'border-danger',
                      v.jump && 'border-warning',
                    )}
                    value={v.r.price}
                    onChange={(e) => update(v.l.id, { price: e.target.value })}
                  />
                </div>
                {v.jump ? (
                  <span className="text-body-sm text-muted-foreground">
                    Was {formatMoney(v.previous)}
                  </span>
                ) : null}
                {v.shortBy > 0 ? (
                  <span className="text-body-sm text-warning">{unitsText(v.shortBy)} short</span>
                ) : null}
              </div>
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-2 xl:grid-cols-[1fr_20rem]">
          <div className="grid content-start gap-2">
            {checks > 0 ? (
              <div className="flex gap-1 rounded-lg bg-warning-soft p-2 text-body">
                <AlertTriangle aria-hidden className="mt-0.5 shrink-0 text-warning" />
                <p>
                  <strong>
                    {checks} thing{checks === 1 ? '' : 's'} to check.
                  </strong>{' '}
                  {jumps
                    .map(
                      (v) =>
                        `${v.l.itemName} costs ${Math.abs(v.change! / 10_000).toFixed(1)}% ${v.change! > 0 ? 'more' : 'less'} than the last delivery.`,
                    )
                    .join(' ')}{' '}
                  {shorts
                    .map(
                      (v) =>
                        `${unitsText(v.shortBy)} of ${v.l.itemName} ${v.shortBy === 1000 ? 'is' : 'are'} short.`,
                    )
                    .join(' ')}
                  {shorts.length > 0 && !complete ? ' The order stays open for the rest.' : ''}
                </p>
              </div>
            ) : null}
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
              <label className="grid gap-0.5 text-body">
                Invoice or delivery note number
                <Input name="invoice" />
              </label>
              <label className="grid gap-0.5 text-body">
                Sales tax and delivery paid
                <Input
                  name="extra"
                  inputMode="decimal"
                  placeholder="0.00"
                  value={extra}
                  onChange={(e) => setExtra(e.target.value)}
                  className={cn(extraMinor === null && 'border-danger')}
                />
              </label>
            </div>
            <PlaceField places={places} id="receive-place" label="Put into" />
            {shorts.length > 0 ? (
              <label className="flex items-center gap-1 text-body">
                <input
                  type="checkbox"
                  name="complete"
                  checked={complete}
                  onChange={(e) => setComplete(e.target.checked)}
                  className="size-2 accent-primary"
                />
                The rest is not coming: close the order
              </label>
            ) : null}
            <FormError message={actionData?.error} />
          </div>
          <div className="rounded-lg border bg-surface p-2.5">
            <dl className="grid gap-0.5 text-body">
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Goods received</dt>
                <dd className="tabular-nums">{formatMoney(goods)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Sales tax and delivery</dt>
                <dd className="tabular-nums">{formatMoney(extraMinor ?? 0)}</dd>
              </div>
              <div className="mt-1 flex items-baseline justify-between border-t pt-1">
                <dt className="font-semibold">Payable to {order.supplierName}</dt>
                <dd className="text-amount-lg font-semibold tabular-nums">{formatMoney(total)}</dd>
              </div>
            </dl>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="flex items-center gap-1 text-body-sm text-muted-foreground">
            <Lock aria-hidden className="size-1.5" /> Only people who may receive deliveries can do
            this. Posts: Inventory +{formatMoney(total)}, Accounts payable +{formatMoney(total)}.
          </p>
          <div className="flex gap-1">
            <Button asChild variant="outline">
              <Link to={`/purchasing/${order.id}`}>Save for later</Link>
            </Button>
            <Button type="submit" disabled={saving || invalid || none}>
              {saving ? 'Receiving…' : 'Receive goods'}
            </Button>
          </div>
        </div>
      </Form>
    </>
  );
}
