import {
  chargedQuantity,
  computeTax,
  REFUND_REASONS,
  type Order,
  type Payment,
  type PaymentMethod,
} from '@tably/domain';
import { heldOn, shareOf } from '@tably/pos-core';
import { Button, Card, cn, Input, StatusPill } from '@tably/ui';
import {
  Banknote,
  BookUser,
  Check,
  CreditCard,
  Minus,
  Plus,
  Printer,
  RotateCcw,
} from 'lucide-react';
import { useContext, useEffect, useState } from 'react';
import { api, ApiError } from './api';
import { ApprovalDialog } from './approval';
import { billCheck, CheckPill } from './cashier';
import { Bar, Loading, MethodTile, methodLabel, orderTitle, timeOf, useOrder } from './payment';
import { formatMoney } from './selection';
import { ShellContext, shortName } from './shell';

/** Today's closed bills at this location: reprint a receipt or refund. */
export function ClosedBillsScreen({
  locationId,
  onBack,
  onOpen,
}: {
  locationId: string;
  onBack: () => void;
  onOpen: (orderId: string) => void;
}) {
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api.closedOrders(locationId).then(
      (r) => live && setOrders(r.orders),
      (e: unknown) => live && setError(e instanceof ApiError ? e.message : 'Could not load'),
    );
    return () => {
      live = false;
    };
  }, [locationId]);
  if (!orders) return <Loading title="Closed bills" error={error} onBack={onBack} />;

  return (
    <>
      <Bar title="Closed bills" onBack={onBack} />
      <main className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto p-2.5">
        <h1 className="text-display font-semibold">Closed bills today</h1>
        {orders.length === 0 ? (
          <p className="text-body-lg text-muted-foreground">No bills have been paid yet today.</p>
        ) : (
          <ul className="grid gap-1" aria-label="Closed bills">
            {orders.map((o) => {
              const fully = o.refundedMinor >= o.totalMinor && o.totalMinor > 0;
              return (
                <li key={o.id}>
                  <button
                    type="button"
                    onClick={() => onOpen(o.id)}
                    aria-label={`${orderTitle(o)}, ${formatMoney(o.totalMinor)}`}
                    className="flex w-full items-center gap-2 rounded-lg border bg-surface px-2 py-1.5 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-title-sm font-semibold">{orderTitle(o)}</div>
                      <div className="text-body text-muted-foreground">
                        #{o.orderNumber}
                        {o.closedAt ? ` · closed ${timeOf(o.closedAt)}` : ''}
                        {o.openedByName ? ` · ${shortName(o.openedByName)}` : ''}
                      </div>
                    </div>
                    <CheckPill check={billCheck(o.payments)} />
                    {o.refundedMinor > 0 ? (
                      <StatusPill tone="warning">
                        {fully ? 'Refunded' : `Refunded ${formatMoney(o.refundedMinor)}`}
                      </StatusPill>
                    ) : null}
                    <span className="text-title-sm font-semibold tabular-nums">
                      {formatMoney(o.totalMinor)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </main>
    </>
  );
}

function QuantityPicker({
  value,
  max,
  label,
  onChange,
}: {
  value: number;
  max: number;
  label: string;
  onChange: (n: number) => void;
}) {
  return (
    <div
      className="flex h-6 items-center rounded-lg border bg-surface"
      role="group"
      aria-label={label}
    >
      <Button
        variant="ghost"
        className="h-full w-6 rounded-r-none"
        aria-label="Fewer"
        disabled={value <= 0}
        onClick={() => onChange(value - 1)}
      >
        <Minus aria-hidden />
      </Button>
      <span className="w-4 text-center text-title-sm font-semibold tabular-nums">{value}</span>
      <Button
        variant="ghost"
        className="h-full w-6 rounded-l-none"
        aria-label="More"
        disabled={value >= max}
        onClick={() => onChange(value + 1)}
      >
        <Plus aria-hidden />
      </Button>
    </div>
  );
}

/** Refund a closed bill, fully or by item, to cash, card or guest credit (a manager approves when needed). */
export function RefundScreen({
  orderId,
  onBack,
  onReceipt,
}: {
  orderId: string;
  onBack: () => void;
  onReceipt: () => void;
}) {
  const { me, online } = useContext(ShellContext);
  const { order, setOrder, error } = useOrder(orderId);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [chosenMethod, setMethod] = useState<PaymentMethod | null>(null);
  const [chosenAccount, setAccount] = useState<string | null>(null);
  const [reference, setReference] = useState('');
  const [includeTips, setIncludeTips] = useState(false);
  const [approving, setApproving] = useState(false);
  const [done, setDone] = useState<Payment[] | null>(null);

  if (!order) return <Loading title="Refund" error={error} onBack={onBack} />;
  // What is on an account was never paid here: it goes back to the account.
  const held = heldOn(order);
  const accounts = [...held.accounts].flatMap(([id, minor]) =>
    minor > 0
      ? [{ id, minor, name: order.payments.find((p) => p.customerId === id)?.customerName }]
      : [],
  );
  const asMoney = accounts.length === 0 || held.moneyMinor > 0;
  const method = chosenMethod ?? (asMoney ? 'cash' : 'account');
  const title = `${orderTitle(order)} · #${order.orderNumber}`;
  const live = order.lines.filter((l) => l.status !== 'void' && chargedQuantity(l) > 0);
  const remaining = (id: string) => {
    const l = live.find((x) => x.id === id)!;
    return chargedQuantity(l) - l.refundedQuantity;
  };
  const chosen = live.filter((l) => (qty[l.id] ?? 0) > 0);
  const everything =
    live.some((l) => remaining(l.id) > 0) &&
    live.every((l) => (qty[l.id] ?? 0) === remaining(l.id));
  const tipsLeft = order.tipsMinor - order.refundedTipsMinor;
  // What the server will give back; the last of a line returns exactly what is left of it.
  const amount = chosen.reduce((s, l) => {
    const q = qty[l.id]!;
    return (
      s +
      (q === chargedQuantity(l)
        ? l.grossMinor
        : computeTax(shareOf(l, l.netMinor, q), l.taxRatePpm).grossMinor)
    );
  }, 0);
  const tip = everything && includeTips ? tipsLeft : 0;
  const total = amount + tip;
  const onAccounts = accounts.reduce((n, a) => n + a.minor, 0);
  const account = method === 'account' ? (chosenAccount ?? accounts[0]?.id ?? null) : null;
  // Cash or card gives back what was paid in money; the rest comes off the accounts (`refundTenders`).
  const offAccounts =
    method === 'account' ? amount : Math.min(onAccounts, Math.max(0, amount - held.moneyMinor));
  const tooMuch = method === 'account' && amount + tip > onAccounts;

  if (done) {
    const sum = done.reduce((n, p) => n + p.amountMinor + p.tipMinor, 0);
    const ways = [...new Set(done.map((p) => methodLabel(p).toLowerCase()))].join(' and ');
    return (
      <>
        <Bar title={title} onBack={onBack} />
        <main className="m-auto flex w-full max-w-60 flex-col gap-2 p-3">
          <Card className="flex flex-col items-center gap-1.5 p-4 text-center" role="status">
            <span className="flex size-7 items-center justify-center rounded-full bg-success-soft text-success">
              <Check className="size-3.5" aria-hidden />
            </span>
            <h1 className="text-title font-semibold">
              {formatMoney(sum)} refunded to {ways}
            </h1>
            {done.map((p) => {
              const back = formatMoney(p.amountMinor + p.tipMinor);
              return (
                <p key={p.id} className="text-body-lg text-muted-foreground">
                  {p.method === 'cash'
                    ? `Give ${back} back from the drawer.`
                    : p.method === 'account'
                      ? `${p.customerName ?? 'The guest'} owes ${back} less.`
                      : `Refund ${back} to the guest's card on the card machine.`}
                </p>
              );
            })}
          </Card>
          <div className="grid grid-cols-2 gap-1.5">
            <Button variant="outline" size="lg" onClick={onReceipt}>
              <Printer aria-hidden /> Receipt
            </Button>
            <Button size="lg" onClick={onBack}>
              Done
            </Button>
          </div>
        </main>
      </>
    );
  }

  return (
    <>
      <Bar title={title} onBack={onBack} />
      <main className="flex min-h-0 flex-1 gap-2 overflow-auto p-2.5">
        <Card className="flex min-w-0 flex-1 flex-col gap-1.5 p-2.5" aria-label="Items to refund">
          <div className="flex items-center justify-between">
            <h1 className="text-title font-semibold">
              Refund · {formatMoney(order.totalMinor)} bill
            </h1>
            <Button
              variant="outline"
              onClick={() => setQty(Object.fromEntries(live.map((l) => [l.id, remaining(l.id)])))}
            >
              Select everything
            </Button>
          </div>
          <ul className="grid gap-1">
            {live.map((l) => {
              const left = remaining(l.id);
              return (
                <li
                  key={l.id}
                  className={cn(
                    'flex items-center gap-1.5 rounded-lg border bg-background px-1.5 py-1',
                    left === 0 && 'opacity-60',
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-body-lg font-medium">
                      {chargedQuantity(l)}× {l.name}
                    </div>
                    <div className="text-body text-muted-foreground">
                      {formatMoney(l.grossMinor)} with tax
                      {l.refundedQuantity > 0 ? ` · ${l.refundedQuantity} refunded` : ''}
                    </div>
                  </div>
                  {left > 0 ? (
                    <QuantityPicker
                      label={`Refund ${l.name}`}
                      value={qty[l.id] ?? 0}
                      max={left}
                      onChange={(n) => setQty((q) => ({ ...q, [l.id]: n }))}
                    />
                  ) : (
                    <StatusPill tone="warning">Refunded</StatusPill>
                  )}
                </li>
              );
            })}
          </ul>
        </Card>

        <Card className="flex w-58 shrink-0 flex-col gap-1.5 p-2.5" aria-label="Refund">
          <div className="rounded-lg bg-background p-2 text-right">
            <div className="text-body-lg text-muted-foreground">Refund</div>
            <div className="text-amount-lg font-bold tabular-nums" aria-label="Refund amount">
              {formatMoney(amount + tip)}
            </div>
            {tip > 0 ? (
              <div className="text-body text-muted-foreground">
                includes {formatMoney(tip)} tips
              </div>
            ) : null}
          </div>
          {everything && tipsLeft > 0 ? (
            <label className="flex items-center gap-1 text-body-lg">
              <input
                type="checkbox"
                className="size-2.5 accent-primary"
                checked={includeTips}
                onChange={(e) => setIncludeTips(e.target.checked)}
              />
              Give back the {formatMoney(tipsLeft)} tips too
            </label>
          ) : null}
          <div className={cn('grid grid-cols-2 gap-1', !asMoney && 'hidden')}>
            <MethodTile
              icon={<Banknote className="size-2.5" aria-hidden />}
              title="Cash"
              detail="From the drawer"
              selected={method === 'cash'}
              onClick={() => setMethod('cash')}
            />
            <MethodTile
              icon={<CreditCard className="size-2.5" aria-hidden />}
              title="Card"
              detail="On the card machine"
              selected={method === 'card'}
              onClick={() => setMethod('card')}
            />
          </div>
          {accounts.map((a) => (
            <MethodTile
              key={a.id}
              icon={<BookUser className="size-2.5" aria-hidden />}
              title="Guest credit"
              detail={`Off what ${a.name ?? 'the guest'} owes`}
              selected={account === a.id}
              onClick={() => {
                setMethod('account');
                setAccount(a.id);
              }}
            />
          ))}
          {tooMuch ? (
            <p className="rounded-lg bg-warning-soft px-2 py-1 text-body text-warning">
              Only {formatMoney(onAccounts)} of this bill is on guest credit. Choose cash or card:
              the rest still comes off the account.
            </p>
          ) : method !== 'account' && offAccounts > 0 ? (
            <p className="rounded-lg bg-info-soft px-2 py-1 text-body text-info">
              {formatMoney(total - offAccounts)} back in {method}, {formatMoney(offAccounts)} off
              what is owed for this bill.
            </p>
          ) : null}
          {method === 'card' ? (
            <label
              className="grid gap-0.5 text-body-sm text-muted-foreground"
              htmlFor="refund-code"
            >
              Approval code (optional)
              <Input
                id="refund-code"
                value={reference}
                maxLength={12}
                autoComplete="off"
                onChange={(e) => setReference(e.target.value.replace(/[^A-Za-z0-9]/g, ''))}
              />
            </label>
          ) : null}
          <Button
            size="lg"
            variant="destructive"
            className="mt-auto"
            disabled={!online || amount <= 0 || tooMuch}
            onClick={() => setApproving(true)}
          >
            <RotateCcw aria-hidden /> Refund {formatMoney(amount + tip)}
          </Button>
        </Card>
      </main>
      {approving ? (
        <ApprovalDialog
          title={`Refund ${formatMoney(amount + tip)}`}
          description={`${orderTitle(order)} · to ${methodLabel({ method }).toLowerCase()}`}
          reasons={REFUND_REASONS}
          needsApproval={!me?.canRefund}
          permission="payments:refund"
          confirmLabel={me?.canRefund ? 'Refund' : 'Approve refund'}
          note="Posted to the ledger as a reversal with this reason, the requester and the approver."
          onClose={() => setApproving(false)}
          onConfirm={async (reason, approval) => {
            const result = await api.refund(order.id, {
              method,
              reference: method === 'card' ? reference || null : null,
              reason,
              lines: everything
                ? undefined
                : chosen.map((l) => ({ lineId: l.id, quantity: qty[l.id]! })),
              customerId: account ?? undefined,
              includeTips: everything && includeTips,
              approval,
            });
            setOrder(result.order);
            setDone(result.refunds);
            setApproving(false);
          }}
        />
      ) : null}
    </>
  );
}
