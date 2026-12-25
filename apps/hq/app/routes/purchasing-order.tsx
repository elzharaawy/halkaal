import type { PurchaseOrder } from '@tably/domain';
import {
  Button,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { Check, Copy, Info, PackageCheck, Pencil, Printer, Send, X } from 'lucide-react';
import { useState } from 'react';
import { Link, redirect, useFetcher } from 'react-router';
import {
  FormError,
  PageHeader,
  PurchasingTabs,
  fail,
  usePermissions,
  type ActionResult,
} from '../components/bits';
import { useClockOf } from '../components/location-clock';
import { api, apiOrThrow } from '../lib/api.server';
import { formatMoney } from '../lib/money';
import { PO_LABEL, PO_TONE, poNumber, shortDate, unitsText } from '../lib/purchasing';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/purchasing-order';

export const meta: Route.MetaFunction = () => [{ title: 'Purchase order · Tably HQ' }];

export const handle: PageHandle = { section: 'Purchasing', title: 'Purchase order' };

export async function loader({ context, params }: Route.LoaderArgs) {
  const order = await apiOrThrow<PurchaseOrder>(context, `/purchase-orders/${params.id}`);
  return { order };
}

export async function action({
  request,
  context,
  params,
}: Route.ActionArgs): Promise<ActionResult | Response> {
  const kind = String((await request.formData()).get('kind') ?? '');
  if (kind !== 'send' && kind !== 'cancel' && kind !== 'close') return fail('Unknown action');
  const r = await api(context, `/purchase-orders/${params.id}/${kind}`, { method: 'POST' });
  if (!r.ok) return fail(r.error?.message ?? 'Something went wrong');
  return redirect(`/purchasing/${params.id}`);
}

/** The order as plain text, to paste into an email or a message. */
function orderText(o: PurchaseOrder): string {
  const lines = o.lines.map(
    (l) =>
      `${unitsText(l.orderedMilli)} × ${l.itemName} (${l.unitName}) at ${formatMoney(l.unitPriceMinor)} = ${formatMoney(l.lineTotalMinor)}`,
  );
  return [
    `Purchase order ${poNumber(o.number)} for ${o.supplierName}`,
    o.expectedDate ? `Expected: ${shortDate(o.expectedDate)}` : null,
    '',
    ...lines,
    '',
    `Goods: ${formatMoney(o.goodsMinor)}`,
    o.extraMinor > 0 ? `Sales tax and delivery (estimate): ${formatMoney(o.extraMinor)}` : null,
    `Total: ${formatMoney(o.totalMinor)}`,
    o.notes ? `\nNotes: ${o.notes}` : null,
  ]
    .filter((x): x is string => x !== null)
    .join('\n');
}

export default function PurchaseOrderPage({ loaderData }: Route.ComponentProps) {
  const { order: o } = loaderData;
  const clock = useClockOf()(o.locationId);
  const perms = usePermissions();
  const fetcher = useFetcher<typeof action>();
  const [copied, setCopied] = useState(false);
  const canManage = perms.includes('inventory:manage');
  const canReceive = perms.includes('inventory:receive');
  const waiting = o.status === 'sent' || o.status === 'part_received';
  const act = (kind: string) => fetcher.submit({ kind }, { method: 'post' });
  const busy = fetcher.state !== 'idle';

  return (
    <>
      <PageHeader
        description={`${poNumber(o.number)} · ${o.supplierName}`}
        actions={
          <>
            <Button variant="outline" onClick={() => window.print()}>
              <Printer aria-hidden /> Print
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                void navigator.clipboard.writeText(orderText(o)).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                });
              }}
            >
              {copied ? <Check aria-hidden /> : <Copy aria-hidden />}{' '}
              {copied ? 'Copied' : 'Copy order text'}
            </Button>
            {o.status === 'draft' && canManage ? (
              <>
                <Button variant="outline" asChild>
                  <Link to={`/purchasing/${o.id}/edit`}>
                    <Pencil aria-hidden /> Edit
                  </Link>
                </Button>
                <Button disabled={busy} onClick={() => act('send')}>
                  <Send aria-hidden /> Mark as sent
                </Button>
              </>
            ) : null}
            {waiting && canReceive ? (
              <Button asChild>
                <Link to={`/purchasing/${o.id}/receive`}>
                  <PackageCheck aria-hidden /> Receive goods
                </Link>
              </Button>
            ) : null}
          </>
        }
      />
      <PurchasingTabs />
      <div className="flex flex-wrap items-center gap-1.5">
        <StatusPill tone={PO_TONE[o.status]}>{PO_LABEL[o.status]}</StatusPill>
        <p className="text-body text-muted-foreground">
          {o.sentAt
            ? `Sent ${clock.day(o.sentAt)} by ${o.sentByName ?? 'staff'} · `
            : `Drafted by ${o.createdByName ?? 'staff'} · `}
          expected {shortDate(o.expectedDate)} · terms Net {o.paymentTermsDays}
        </p>
      </div>
      <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
      <div className="grid grid-cols-1 gap-2 xl:grid-cols-[1fr_20rem]">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Stock item</TableHead>
              <TableHead>Unit</TableHead>
              <TableHead className="text-right">Quantity</TableHead>
              <TableHead className="text-right">Unit price</TableHead>
              <TableHead className="text-right">Line total</TableHead>
              <TableHead className="text-right">Received</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {o.lines.map((l) => (
              <TableRow key={l.id}>
                <TableCell className="font-medium">{l.itemName}</TableCell>
                <TableCell>{l.unitName}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {unitsText(l.orderedMilli)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatMoney(l.unitPriceMinor)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatMoney(l.lineTotalMinor)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {unitsText(l.receivedMilli)} of {unitsText(l.orderedMilli)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <div className="grid content-start gap-2">
          <div className="rounded-lg border bg-surface p-2.5">
            <h2 className="mb-1 text-title-sm font-semibold">Totals</h2>
            <dl className="grid gap-0.5 text-body">
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Goods</dt>
                <dd className="tabular-nums">{formatMoney(o.goodsMinor)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Sales tax and delivery</dt>
                <dd className="tabular-nums">{formatMoney(o.extraMinor)}</dd>
              </div>
              <div className="mt-1 flex items-baseline justify-between border-t pt-1">
                <dt className="font-semibold">We will owe</dt>
                <dd className="text-amount-lg font-semibold tabular-nums">
                  {formatMoney(o.totalMinor)}
                </dd>
              </div>
            </dl>
          </div>
          <div className="flex gap-1 rounded-lg bg-info-soft p-2 text-body">
            <Info aria-hidden className="mt-0.5 shrink-0 text-info" />
            <p>
              <strong>Tax is part of the cost.</strong> Sales tax and fees paid on a delivery are
              spread over its lines, so each item&apos;s average cost includes them. There is no tax
              to reclaim.
            </p>
          </div>
          {o.notes ? (
            <div className="rounded-lg border bg-surface p-2.5">
              <h2 className="mb-0.5 text-title-sm font-semibold">Notes to supplier</h2>
              <p className="text-body text-muted-foreground">{o.notes}</p>
            </div>
          ) : null}
          {o.receipts.length > 0 ? (
            <div className="rounded-lg border bg-surface p-2.5">
              <h2 className="mb-1 text-title-sm font-semibold">Deliveries</h2>
              <ul className="grid gap-1 text-body">
                {o.receipts.map((r) => (
                  <li key={r.id} className="flex justify-between gap-1">
                    <span>
                      {shortDate(r.entryDate)}
                      {r.invoiceNumber ? ` · ${r.invoiceNumber}` : ''}
                      <span className="block text-body-sm text-muted-foreground">
                        by {r.byName ?? 'staff'}
                      </span>
                    </span>
                    <span className="text-right tabular-nums">
                      {formatMoney(r.totalMinor)}
                      {r.billId ? (
                        <Link
                          to="/purchasing/bills"
                          className="block text-body-sm text-primary hover:underline"
                        >
                          Bill
                        </Link>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {canManage && (o.status === 'draft' || o.status === 'sent') ? (
            <Button variant="outline" disabled={busy} onClick={() => act('cancel')}>
              <X aria-hidden /> Cancel order
            </Button>
          ) : null}
          {canManage && o.status === 'part_received' ? (
            <Button variant="outline" disabled={busy} onClick={() => act('close')}>
              Close order: the rest is not coming
            </Button>
          ) : null}
        </div>
      </div>
    </>
  );
}
