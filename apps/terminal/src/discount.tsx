import {
  chargedQuantity,
  DISCOUNT_REASONS,
  discountLabel,
  discountValue,
  formatRate,
  limitLabel,
  menuSubtotal,
  newId,
  OTHER_DISCOUNT,
  parseMajor,
  type DiscountKind,
  type Order,
  type PosMenu,
} from '@tably/domain';
import { discountRows, PosError } from '@tably/pos-core';
import { Button, cn, Input, Modal, ModalContent } from '@tably/ui';
import { Lock } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { ApiError } from './api';
import { ApprovalDialog } from './approval';
import { discountLocal, type WantedDiscount } from './local-order';
import type { pos } from './offline';
import { formatMoney } from './selection';
import { orderRef } from './shell';

export type GivenAway = Omit<Parameters<typeof pos.discount>[1], 'version'>;

/** "10" as a %, "2.50" as dollars; null while it is not a number that can be given. */
export function readOther(kind: DiscountKind, typed: string): number | null {
  if (kind === 'amount') {
    const minor = parseMajor(typed);
    return minor !== null && minor > 0 ? minor : null;
  }
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(typed.trim())) return null;
  return Math.round(Number(typed) * 10_000) || null;
}

/** What the bill would be with it: the same rules as the server's, so the figures are the ones on the receipt. */
function tryOut(order: Order, menu: PosMenu, wanted: WantedDiscount, manager: boolean) {
  try {
    return {
      order: discountLocal(order, menu, wanted, {
        manager,
        reason: 'preview',
        byName: '-',
        approvedByName: null,
        now: new Date(),
      }),
      code: null,
      problem: null,
    };
  } catch (e) {
    if (e instanceof PosError) return { order: null, code: e.code, problem: e.message };
    throw e;
  }
}

/** Discount on the bill or an item (design: terminal-discount): the list from HQ, or an amount typed by hand. */
export function DiscountDialog({
  order,
  menu,
  canDiscount,
  offline,
  draft = false,
  onClose,
  onGive,
}: {
  order: Order;
  menu: PosMenu;
  /** An order that is not placed yet: the manager's PIN is asked for when it is. */
  draft?: boolean;
  /** May give any discount without a manager's PIN. */
  canDiscount: boolean;
  offline: boolean;
  onClose: () => void;
  onGive: (given: GivenAway, what: string) => Promise<void>;
}) {
  const items = order.lines.filter((l) => l.status === 'sent' && chargedQuantity(l) > 0);
  const paid = order.payments.length > 0;
  const [lineId, setLineId] = useState<string | null>(paid ? (items[0]?.id ?? null) : null);
  const [picked, setPicked] = useState<string | 'other' | null>(null);
  const [otherKind, setOtherKind] = useState<DiscountKind>('percent');
  const [typed, setTyped] = useState('');
  const [reason, setReason] = useState('');
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [commandId] = useState(newId);

  const list = menu.discounts?.list ?? [];
  const limit = menu.discounts?.limit;
  const otherValue = readOther(otherKind, typed);
  const chosen = list.find((d) => d.id === picked);
  const wanted: WantedDiscount | null = chosen
    ? { lineId, discountId: chosen.id, kind: chosen.kind, value: chosen.value }
    : picked === 'other' && otherValue
      ? { lineId, discountId: null, kind: otherKind, value: otherValue }
      : null;
  // Asked as a manager for the figures, and as staff to know whether a manager is needed.
  const after = wanted ? tryOut(order, menu, wanted, true) : null;
  const over = wanted ? tryOut(order, menu, wanted, false).code === 'APPROVAL_REQUIRED' : false;
  const row = after?.order
    ? discountRows(after.order).find((r) => (r.line?.id ?? null) === lineId)
    : undefined;
  const line = items.find((l) => l.id === lineId);
  const on = line ? line.name : 'the whole bill';
  const off = formatMoney(row?.amountMinor ?? 0);
  const table = order.tableName ? `Table ${order.tableName}` : 'Takeaway';

  const give = (approval: GivenAway['approval'], why: string | null, id: string) =>
    onGive(
      {
        ...wanted!,
        reason: why,
        approval,
        commandId: id,
        label: `${row?.label ?? OTHER_DISCOUNT} off ${on}${order.tableName ? `, table ${order.tableName}` : ''}`,
      },
      `${off} off ${on}`,
    );

  if (asking && after?.order && row)
    return (
      <ApprovalDialog
        title={`${discountValue(wanted!)} off ${on}${wanted!.kind === 'percent' ? ` (${off})` : ''}`}
        description={
          chosen || !limit
            ? `more than the ${limit ? limitLabel(limit) : 'staff limit'} staff can give`
            : 'typed by hand'
        }
        reasons={DISCOUNT_REASONS}
        reason={reason.trim() || undefined}
        needsApproval={!canDiscount || offline}
        permission="orders:discount"
        offline={offline}
        destructive={false}
        confirmLabel={canDiscount && !offline ? `Give ${off} off` : `Approve ${off} off`}
        note={`On the order and in the audit inbox. Bill after it: ${formatMoney(after.order.subtotalMinor)} + ${formatMoney(after.order.taxMinor)} tax = ${formatMoney(after.order.totalMinor)}`}
        onClose={() => setAsking(false)}
        onConfirm={(why, approval, id) => give(approval ?? null, why, id)}
      />
    );

  const now = async () => {
    setBusy(true);
    setError(null);
    try {
      await give(undefined, reason.trim() || null, commandId);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
      setBusy(false);
    }
  };

  const chip = (id: string | null, text: string, disabled = false) => (
    <button
      key={id ?? 'bill'}
      type="button"
      role="radio"
      aria-checked={lineId === id}
      disabled={disabled}
      onClick={() => setLineId(id)}
      className={cn(
        'h-6 max-w-full truncate rounded-full border px-2 text-body-lg transition-colors disabled:opacity-50',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
        lineId === id ? 'border-primary bg-primary-soft text-primary' : 'bg-surface hover:bg-muted',
      )}
    >
      {text}
    </button>
  );
  const card = (id: string, name: string, sub: string, code: string | null) => (
    <button
      key={id}
      type="button"
      role="radio"
      aria-checked={picked === id}
      disabled={code !== null && code !== 'APPROVAL_REQUIRED'}
      onClick={() => setPicked(id)}
      className={cn(
        'flex min-h-8 items-center gap-1 rounded-lg border-2 px-2 py-1 text-left transition-colors disabled:opacity-50',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
        picked === id
          ? 'border-primary bg-primary-soft'
          : 'border-border bg-surface hover:bg-muted',
      )}
    >
      <span className="min-w-0 flex-1">
        <span className="block text-title-sm font-semibold">{name}</span>
        <span className="block text-body text-muted-foreground">
          {code === 'NO_ALCOHOL' ? 'Not on alcohol' : sub}
        </span>
      </span>
      {code === 'APPROVAL_REQUIRED' && !canDiscount ? (
        <span className="flex shrink-0 items-center gap-0.5 text-body text-muted-foreground">
          <Lock className="size-1.75" aria-hidden /> Manager
        </span>
      ) : null}
    </button>
  );
  const shown = after?.order ?? order;
  const rates = [
    ...new Set(shown.lines.filter((l) => l.status !== 'void').map((l) => l.taxRatePpm)),
  ];

  return (
    <Modal open onOpenChange={(o) => !o && onClose()}>
      <ModalContent
        title="Discount"
        description={[
          draft ? 'On the whole order.' : `${table} · ${orderRef(order.orderNumber)}.`,
          canDiscount || !limit ? null : `You can give up to ${limitLabel(limit)}.`,
        ]
          .filter(Boolean)
          .join(' ')}
        className="max-w-110 gap-2.5"
      >
        <div className="grid grid-cols-[minmax(0,1fr)_300px] gap-3">
          <div className="grid content-start gap-1.5">
            <div
              role="radiogroup"
              aria-label="On"
              className="flex max-h-14 flex-wrap gap-1 overflow-auto"
            >
              {chip(null, 'Whole bill', paid)}
              {items.map((l) =>
                chip(
                  l.id,
                  `${l.quantity > 1 ? `${l.quantity}× ` : ''}${l.name} ${formatMoney(l.netMinor + (l.discountMinor ?? 0))}`,
                ),
              )}
            </div>
            {paid ? (
              <p className="text-body text-muted-foreground">
                Someone has already paid, so the whole bill can have no new discount.
              </p>
            ) : null}
            <div role="radiogroup" aria-label="Discount" className="grid grid-cols-2 gap-1">
              {list.map((d) =>
                card(
                  d.id,
                  d.name,
                  `${discountValue(d)} off`,
                  tryOut(
                    order,
                    menu,
                    { lineId, discountId: d.id, kind: d.kind, value: d.value },
                    false,
                  ).code,
                ),
              )}
              {card('other', 'Other amount', 'Type a % or $', 'APPROVAL_REQUIRED')}
            </div>
            {picked === 'other' ? (
              <div className="flex gap-1">
                {(['percent', 'amount'] as const).map((k) => (
                  <Button
                    key={k}
                    size="lg"
                    variant={otherKind === k ? 'primary' : 'outline'}
                    aria-pressed={otherKind === k}
                    aria-label={k === 'percent' ? 'Percent' : 'Dollars'}
                    onClick={() => setOtherKind(k)}
                  >
                    {k === 'percent' ? '%' : '$'}
                  </Button>
                ))}
                <Input
                  aria-label="Amount off"
                  inputMode="decimal"
                  placeholder={otherKind === 'percent' ? '15' : '5.00'}
                  value={typed}
                  autoFocus
                  onChange={(e) => setTyped(e.target.value)}
                  className="h-7 text-body-lg"
                />
              </div>
            ) : null}
            <label className="grid gap-0.5">
              <span className="text-body-lg font-medium">
                Reason{over && !draft ? '' : ' (optional)'}
              </span>
              <Input
                value={reason}
                maxLength={200}
                placeholder="Shown to managers, not on the receipt"
                onChange={(e) => setReason(e.target.value)}
                className="h-6 text-body-lg"
              />
            </label>
          </div>
          <div
            role="region"
            aria-label="The bill after it"
            className="grid content-start gap-1 rounded-lg bg-background p-2 text-body-lg tabular-nums"
          >
            <h3 className="font-semibold">The bill after it</h3>
            <Row label="Subtotal">{formatMoney(menuSubtotal(shown))}</Row>
            {discountRows(shown).map((d) => (
              <Row
                key={`${d.given.id}:${d.line?.id ?? ''}`}
                label={d.line ? `${d.label} on ${d.line.name}` : d.label}
              >
                −{formatMoney(d.amountMinor)}
              </Row>
            ))}
            <Row label={rates.length === 1 ? `Tax ${formatRate(rates[0]!)}` : 'Tax'}>
              {formatMoney(shown.taxMinor)}
            </Row>
            <div className="flex justify-between border-t pt-1 text-title font-bold">
              <span>Total</span>
              <span>{formatMoney(shown.totalMinor)}</span>
            </div>
            <p className="text-body text-muted-foreground">
              Tax is worked out on the price after the discount. The kitchen sees no change.
            </p>
          </div>
        </div>
        {(error ?? after?.problem) ? (
          <p role="alert" className="text-body-lg text-danger">
            {error ?? after?.problem}
          </p>
        ) : null}
        <div className="sticky -bottom-3 z-10 -mx-3 -mb-3 flex justify-end gap-1 border-t bg-surface px-3 py-2">
          <Button variant="outline" size="lg" onClick={onClose}>
            Cancel
          </Button>
          <Button
            size="lg"
            disabled={!row || busy}
            onClick={() => (over && !draft ? setAsking(true) : void now())}
          >
            {row ? `Give ${off} off` : 'Give discount'}
          </Button>
        </div>
      </ModalContent>
    </Modal>
  );
}

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex justify-between gap-1">
    <span className="text-muted-foreground">{label}</span>
    <span className="shrink-0">{children}</span>
  </div>
);

/** What is off a bill under its subtotal, each with who gave it and a way to take it off again. */
export function AppliedDiscounts({
  order,
  busy,
  onRemove,
}: {
  order: Order;
  busy: boolean;
  onRemove: (lineId: string | null, label: string) => void;
}) {
  return discountRows(order).map((d) => {
    const label = d.line ? `${d.label} on ${d.line.name}` : d.label;
    return (
      <div
        key={`${d.given.id}:${d.line?.id ?? ''}`}
        className="col-span-2 flex items-start justify-between gap-1 text-primary"
        data-testid="discount-row"
      >
        <dt className="min-w-0">
          {label} · {d.given.byName}
          {order.payments.length === 0 ? (
            <>
              {' · '}
              <button
                type="button"
                className="font-medium underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                aria-label={`Remove ${label}`}
                disabled={busy}
                onClick={() => onRemove(d.line?.id ?? null, discountLabel(d.given))}
              >
                Remove
              </button>
            </>
          ) : null}
        </dt>
        <dd className="shrink-0">−{formatMoney(d.amountMinor)}</dd>
      </div>
    );
  });
}
