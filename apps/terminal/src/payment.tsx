import {
  changeDue,
  type Approval,
  formatRate,
  menuSubtotal,
  METHOD_LABEL,
  newId,
  parseMajor,
  quickTenders,
  splitBill,
  TIP_PRESETS,
  tipForPercent,
  splitEvenly,
  toMajor,
  type BillPart,
  type Order,
  type Payment,
  type PaymentMethod,
  type PosCustomer,
  type TakePayment,
  type Receipt,
  orderPlace,
} from '@tably/domain';
import {
  AmountPad,
  Button,
  Card,
  cn,
  Input,
  Modal,
  ModalContent,
  ModalFooter,
  ReceiptPaper,
  SegmentedControl,
  StatusPill,
} from '@tably/ui';
import {
  Banknote,
  BookUser,
  Check,
  ChevronLeft,
  CreditCard,
  Info,
  Minus,
  Plus,
  Printer,
  Split,
  WifiOff,
} from 'lucide-react';
import { useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { api, ApiError, relayLink } from './api';
import { ApprovalDialog } from './approval';
import { unlocks } from './bills';
import { AccountPanel, creditNeedsPin } from './guest-credit';
import { pos } from './offline';
import { useLogo } from './photos';
import { formatMoney } from './selection';
import { ShellContext, TopBar } from './shell';

/** What a payment screen is asked to take: the whole balance, or one part of a split bill. */
export interface BillTarget {
  label: string;
  amountMinor: number;
  netMinor: number;
  taxMinor: number;
}

export const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });

export const orderTitle = (order: Pick<Order, 'type' | 'tableName' | 'orderNumber'>) =>
  order.tableName ? orderPlace(order) : `${orderPlace(order)} #${order.orderNumber}`;

const taxLabelOf = (order: Order) => {
  const rates = [
    ...new Set(
      order.lines.filter((l) => l.status !== 'void' && l.taxMinor > 0).map((l) => l.taxRatePpm),
    ),
  ];
  return rates.length === 1 ? `Tax ${formatRate(rates[0]!)}` : 'Tax';
};

export const methodLabel = (p: Pick<Payment, 'method'>) => METHOD_LABEL[p.method];

/** The order as it is now. `splitting`: it is marked as being split first, so nothing is moved off or onto it. */
export function useOrder(orderId: string, splitting = false) {
  const [order, setOrder] = useState<Order | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const load = async () => {
      if (splitting)
        try {
          return await api.updateOrder(orderId, { split: true });
        } catch (e) {
          // Paid in full meanwhile: there is nothing to mark, only to show.
          if (!(e instanceof ApiError && e.code === 'ORDER_CLOSED')) throw e;
        }
      return api.order(orderId);
    };
    load().then(
      (o) => live && setOrder(o),
      (e: unknown) => live && setError(e instanceof ApiError ? e.message : 'Could not load'),
    );
    return () => {
      live = false;
    };
  }, [orderId, splitting]);
  return { order, setOrder, error };
}

/** The top bar with a back button and a title ("Table 12 · Seat 2"). */
export function Bar({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <div className="print:hidden">
      <TopBar>
        <button
          type="button"
          onClick={onBack}
          className="flex h-6 items-center gap-0.5 rounded-md px-1 text-title-sm font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <ChevronLeft className="size-2.5" aria-hidden />
          {title}
        </button>
      </TopBar>
    </div>
  );
}

export function Loading({
  title,
  error,
  onBack,
}: {
  title: string;
  error: string | null;
  onBack: () => void;
}) {
  return (
    <>
      <Bar title={title} onBack={onBack} />
      <main className="m-auto text-body-lg">
        {error ? (
          <p role="alert" className="text-danger">
            {error}
          </p>
        ) : (
          <p className="text-muted-foreground">Loading…</p>
        )}
      </main>
    </>
  );
}

export function MethodTile({
  icon,
  title,
  detail,
  selected,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  detail: string;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={cn(
        'flex flex-col items-start gap-1 rounded-xl border-2 bg-surface p-2.5 text-left transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
        selected ? 'border-primary bg-primary-soft' : 'border-border hover:bg-muted',
      )}
    >
      <span className="text-primary">{icon}</span>
      <span className="text-title font-semibold">{title}</span>
      <span className="text-body-lg text-muted-foreground">{detail}</span>
    </button>
  );
}

type TipChoice =
  { kind: 'none' } | { kind: 'percent'; percent: number } | { kind: 'custom'; minor: number };

function TipButton({
  selected,
  onClick,
  detail,
  children,
}: {
  selected: boolean;
  onClick: () => void;
  detail?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={cn(
        'flex h-7 flex-col items-center justify-center rounded-lg border-2 text-title-sm font-semibold transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
        selected ? 'border-primary bg-primary-soft' : 'border-border bg-surface hover:bg-muted',
      )}
    >
      {children}
      {detail ? (
        <span className="text-caption font-normal text-muted-foreground">{detail}</span>
      ) : null}
    </button>
  );
}

function CustomTipDialog({
  open,
  onClose,
  onSet,
}: {
  open: boolean;
  onClose: () => void;
  onSet: (minor: number) => void;
}) {
  const [typed, setTyped] = useState('');
  const minor = parseMajor(typed) ?? 0;
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()}>
      <ModalContent title="Custom tip" className="max-w-50">
        <div className="rounded-lg bg-background px-2 py-1.5 text-right">
          <div className="text-body-lg text-muted-foreground">Tip</div>
          <div className="text-amount-lg font-bold tabular-nums" aria-label="Custom tip amount">
            {formatMoney(minor)}
          </div>
        </div>
        <AmountPad value={typed} onChange={setTyped} label="Tip keypad" />
        <ModalFooter>
          <Button variant="ghost" size="lg" onClick={onClose}>
            Cancel
          </Button>
          <Button size="lg" onClick={() => onSet(minor)}>
            Set tip
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

// ─── take payment ────────────────────────────────────────────────────────────

export function PaymentScreen({
  orderId,
  target,
  onBack,
  onReceipt,
  onDone,
}: {
  orderId: string;
  /** One part of a split bill; the whole balance when absent. */
  target?: BillTarget;
  onBack: () => void;
  onReceipt: () => void;
  onDone: () => void;
}) {
  const { online, me } = useContext(ShellContext);
  const { order, setOrder, error: loadError } = useOrder(orderId);
  const [method, setMethod] = useState<PaymentMethod>('cash');
  /** Guest credit that needs a manager: whose account, and why. */
  const [approving, setApproving] = useState<{ customer: PosCustomer; reason: string } | null>(
    null,
  );
  const [typed, setTyped] = useState('');
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [taken, setTaken] = useState<Payment | null>(null);
  const [tipChoice, setTipChoice] = useState<TipChoice>({ kind: 'none' });
  const [customOpen, setCustomOpen] = useState(false);

  const title = order ? [orderTitle(order), target?.label].filter(Boolean).join(' · ') : 'Payment';
  if (!order) return <Loading title={title} error={loadError} onBack={onBack} />;

  const due = target ? Math.min(target.amountMinor, order.balanceMinor) : order.balanceMinor;
  // Tips are worked out on the price before discounts: the service was the same.
  const tipBase =
    order.subtotalMinor > 0 ? Math.round((due * menuSubtotal(order)) / order.subtotalMinor) : due;
  const tip =
    method === 'account'
      ? 0
      : tipChoice.kind === 'percent'
        ? tipForPercent(tipBase, tipChoice.percent)
        : tipChoice.kind === 'custom'
          ? tipChoice.minor
          : 0;
  const toCollect = due + tip;
  const tendered = parseMajor(typed) ?? 0;
  // Part payments in cash only without a tip: a tip goes with paying the amount due in full.
  const amount = method === 'cash' && tip === 0 ? Math.min(tendered, due) : due;
  const change = method === 'cash' ? changeDue(tendered, toCollect) : 0;
  const enoughCash = tip === 0 ? tendered > 0 : tendered >= toCollect;
  const mayTake = me?.canTakePayments ?? false;
  const canPay =
    mayTake && online && !busy && due > 0 && amount > 0 && (method !== 'cash' || enoughCash);

  const label = target?.label ?? null;
  const take = async (body: TakePayment) => {
    const result = await api.pay(order.id, body);
    setOrder(result.order);
    setTaken(result.payment);
  };
  const account = (customer: PosCustomer, approval?: Approval): TakePayment => ({
    method: 'account',
    approval,
    version: order.version,
    amountMinor: due,
    customerId: customer.id,
    tipMinor: 0,
    label,
  });
  const putOnAccount = (customer: PosCustomer) => {
    const reason = creditNeedsPin(customer, due, me);
    if (reason) setApproving({ customer, reason });
    else void complete(account(customer), customer);
  };

  const complete = async (body: TakePayment, customer?: PosCustomer) => {
    setBusy(true);
    setError(null);
    try {
      await take(body);
    } catch (e) {
      // The account changed since it was looked up: somebody put another bill on it, or it went on hold.
      if (customer && e instanceof ApiError && e.code === 'APPROVAL_REQUIRED')
        setApproving({ customer, reason: e.message });
      else if (e instanceof ApiError && e.code === 'VERSION_CONFLICT') {
        setOrder(await api.order(order.id).catch(() => order));
        setError('This order changed on another device. Check the amount and try again.');
      } else {
        // The time a PIN opened this bill for is over: the order screen asks for it again.
        if (e instanceof ApiError && e.code === 'NOT_YOUR_BILL' && me)
          unlocks.remove(me.membershipId, order.id);
        setError(e instanceof ApiError ? e.message : 'The payment did not go through');
      }
    } finally {
      setBusy(false);
    }
  };
  const payCash = () =>
    complete({
      method: 'cash',
      version: order.version,
      amountMinor: amount,
      tipMinor: tip,
      tenderedMinor: tendered,
      label,
    });
  const payCard = () =>
    complete({
      method: 'card',
      version: order.version,
      amountMinor: amount,
      tipMinor: tip,
      reference: reference.trim() || null,
      label,
    });

  if (taken) {
    const paidInFull = order.status === 'paid';
    return (
      <>
        <Bar title={title} onBack={paidInFull ? onDone : onBack} />
        <main className="m-auto flex w-full max-w-60 flex-col gap-2 p-3">
          <Card className="flex flex-col items-center gap-1.5 p-4 text-center" role="status">
            <span className="flex size-7 items-center justify-center rounded-full bg-success-soft text-success">
              <Check className="size-3.5" aria-hidden />
            </span>
            <h1 className="text-title font-semibold">
              {taken.method === 'account'
                ? `${formatMoney(taken.amountMinor)} put on ${taken.customerName ?? 'the'}${taken.customerName ? "'s" : ''} account`
                : `${formatMoney(taken.amountMinor)} paid by ${methodLabel(taken).toLowerCase()}`}
            </h1>
            {taken.tipMinor > 0 ? (
              <p className="text-body-lg text-muted-foreground">
                Plus a {formatMoney(taken.tipMinor)} tip. Thank you!
              </p>
            ) : null}
            {taken.method === 'cash' ? (
              <div className="mt-1 flex w-full items-center justify-between rounded-lg bg-success-soft px-2.5 py-2">
                <span className="text-title-sm font-semibold text-success">Change due</span>
                <span className="text-amount-lg font-bold tabular-nums text-success">
                  {formatMoney(taken.changeMinor)}
                </span>
              </div>
            ) : null}
            <p className="text-body-lg text-muted-foreground">
              {paidInFull
                ? taken.method === 'account'
                  ? `${orderTitle(order)} is closed. Print the receipt for the guest to sign.`
                  : `${orderTitle(order)} is paid in full.`
                : `${formatMoney(order.balanceMinor)} left to pay on ${orderTitle(order)}.`}
            </p>
          </Card>
          {paidInFull ? (
            <div className="grid grid-cols-2 gap-1.5">
              <Button variant="outline" size="lg" onClick={onReceipt}>
                <Printer aria-hidden /> Receipt
              </Button>
              <Button size="lg" onClick={onDone}>
                Done
              </Button>
            </div>
          ) : (
            <Button size="lg" onClick={onBack}>
              Continue
            </Button>
          )}
        </main>
      </>
    );
  }

  const quick = quickTenders(toCollect);
  return (
    <>
      <Bar title={title} onBack={onBack} />
      <main className="flex min-h-0 flex-1 gap-2 overflow-auto p-2.5">
        <section className="flex min-w-0 flex-1 flex-col gap-2" aria-label="Payment method">
          <Card className="flex items-end justify-between gap-2 p-3">
            <div>
              <div className="text-body-lg text-muted-foreground">Amount due</div>
              <div className="text-amount-lg font-bold tabular-nums" aria-label="Amount due">
                {formatMoney(due)}
              </div>
            </div>
            <dl className="grid grid-cols-[auto_auto] gap-x-1 text-right text-body-lg tabular-nums text-muted-foreground">
              <dt>Subtotal</dt>
              <dd>{formatMoney(target?.netMinor ?? menuSubtotal(order))}</dd>
              {!target && (order.discountMinor ?? 0) > 0 ? (
                <>
                  <dt>Discount</dt>
                  <dd>−{formatMoney(order.discountMinor!)}</dd>
                </>
              ) : null}
              <dt>{taxLabelOf(order)}</dt>
              <dd>{formatMoney(target?.taxMinor ?? order.taxMinor)}</dd>
              {order.paidMinor > 0 && !target ? (
                <>
                  <dt>Paid so far</dt>
                  <dd>{formatMoney(order.paidMinor)}</dd>
                </>
              ) : null}
              {tip > 0 ? (
                <>
                  <dt>Tip</dt>
                  <dd>{formatMoney(tip)}</dd>
                  <dt className="font-semibold text-foreground">With tip</dt>
                  <dd className="font-semibold text-foreground" aria-label="Total with tip">
                    {formatMoney(toCollect)}
                  </dd>
                </>
              ) : null}
            </dl>
          </Card>
          <div className="grid grid-cols-3 gap-1.5">
            <MethodTile
              icon={<Banknote className="size-3" aria-hidden />}
              title="Cash"
              detail="Notes and coins, with change"
              selected={method === 'cash'}
              onClick={() => setMethod('cash')}
            />
            <MethodTile
              icon={<CreditCard className="size-3" aria-hidden />}
              title="Card"
              detail="On the card machine"
              selected={method === 'card'}
              onClick={() => setMethod('card')}
            />
            <MethodTile
              icon={<BookUser className="size-3" aria-hidden />}
              title="Guest credit"
              detail="Pay later, on an account"
              selected={method === 'account'}
              onClick={() => setMethod('account')}
            />
          </div>
          {method === 'account' ? (
            <>
              <p className="flex gap-1 rounded-lg bg-info-soft px-2 py-1.5 text-body-lg">
                <Info className="mt-0.25 size-2.5 shrink-0 text-info" aria-hidden />
                {due === order.balanceMinor
                  ? 'This closes the bill and frees the table. The sale and its tax count today; the guest owes the money until they pay.'
                  : 'This part of the bill goes on the account. The guest owes the money until they pay.'}
              </p>
              <p className="text-body text-muted-foreground">
                No tip on guest credit: take a tip in cash or by card. The guest signs the printed
                receipt.
              </p>
            </>
          ) : null}
          <Card
            className="grid gap-1.5 p-2.5"
            role="group"
            aria-label="Tip"
            hidden={method === 'account'}
          >
            <h2 className="text-title-sm font-semibold">Tip</h2>
            <div className="grid grid-cols-5 gap-1.5">
              <TipButton
                selected={tipChoice.kind === 'none'}
                onClick={() => setTipChoice({ kind: 'none' })}
              >
                No tip
              </TipButton>
              {TIP_PRESETS.map((percent) => (
                <TipButton
                  key={percent}
                  selected={tipChoice.kind === 'percent' && tipChoice.percent === percent}
                  onClick={() => setTipChoice({ kind: 'percent', percent })}
                  detail={formatMoney(tipForPercent(due, percent))}
                >
                  {percent}%
                </TipButton>
              ))}
              <TipButton
                selected={tipChoice.kind === 'custom'}
                onClick={() => setCustomOpen(true)}
                detail={tipChoice.kind === 'custom' ? formatMoney(tipChoice.minor) : undefined}
              >
                Custom
              </TipButton>
            </div>
          </Card>
          <CustomTipDialog
            open={customOpen}
            onClose={() => setCustomOpen(false)}
            onSet={(minor) => {
              setTipChoice(minor > 0 ? { kind: 'custom', minor } : { kind: 'none' });
              setCustomOpen(false);
            }}
          />
          {!online ? (
            <p className="flex items-center gap-1 rounded-lg bg-warning-soft px-2 py-1.5 text-body-lg text-warning">
              <WifiOff className="size-2.5 shrink-0" aria-hidden />
              Offline: payments need the connection until the venue Relay is set up.
            </p>
          ) : null}
          {error ? (
            <p
              role="alert"
              className="rounded-lg bg-danger-soft px-2 py-1.5 text-body-lg text-danger"
            >
              {error}
            </p>
          ) : null}
        </section>

        {method === 'account' ? (
          <AccountPanel order={order} amountMinor={due} canPay={canPay} onPay={putOnAccount} />
        ) : null}
        <Card
          className={cn(
            'flex w-58 shrink-0 flex-col gap-1.5 p-2.5',
            method === 'account' && 'hidden',
          )}
          aria-label={method === 'cash' ? 'Cash' : 'Card'}
        >
          {method === 'cash' ? (
            <>
              <div className="rounded-lg bg-background px-2 py-1.5 text-right">
                <div className="text-body-lg text-muted-foreground">Cash tendered</div>
                <div className="text-amount-lg font-bold tabular-nums" aria-label="Cash tendered">
                  {formatMoney(tendered)}
                </div>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                <Button variant="outline" size="lg" onClick={() => setTyped(toMajor(toCollect))}>
                  Exact
                </Button>
                {quick.map((q) => (
                  <Button key={q} variant="outline" size="lg" onClick={() => setTyped(toMajor(q))}>
                    {formatMoney(q).replace(/\.00$/, '')}
                  </Button>
                ))}
              </div>
              <AmountPad value={typed} onChange={setTyped} label="Cash tendered keypad" />
              <div
                className={cn(
                  'flex items-center justify-between rounded-lg px-2 py-1.5',
                  tendered >= toCollect
                    ? 'bg-success-soft text-success'
                    : 'bg-muted text-muted-foreground',
                )}
              >
                <span className="text-title-sm font-semibold">
                  {tendered >= toCollect || tendered === 0 ? 'Change due' : 'Still to pay'}
                </span>
                <span className="text-display font-bold tabular-nums" aria-label="Change due">
                  {formatMoney(
                    tendered >= toCollect || tendered === 0 ? change : toCollect - tendered,
                  )}
                </span>
              </div>
              <Button size="lg" disabled={!canPay} onClick={() => void payCash()}>
                {tendered > 0 && tendered < toCollect && tip === 0
                  ? `Take ${formatMoney(tendered)} cash`
                  : 'Complete payment'}
              </Button>
            </>
          ) : (
            <>
              <div className="rounded-lg bg-background p-2">
                <div className="text-body-lg text-muted-foreground">Charge on the card machine</div>
                <div className="text-amount-lg font-bold tabular-nums" aria-label="Charge">
                  {formatMoney(toCollect)}
                </div>
                {tip > 0 ? (
                  <div className="text-body text-muted-foreground">
                    {formatMoney(due)} + {formatMoney(tip)} tip
                  </div>
                ) : null}
              </div>
              <ol className="grid list-decimal gap-0.5 pl-2.5 text-body-lg text-muted-foreground">
                <li>Key {formatMoney(toCollect)} into the card machine.</li>
                <li>Let the guest tap, insert or swipe.</li>
                <li>When the machine says approved, confirm here.</li>
              </ol>
              <label className="grid gap-0.5 text-body-sm text-muted-foreground" htmlFor="approval">
                Approval code (optional)
                <Input
                  id="approval"
                  value={reference}
                  maxLength={12}
                  autoComplete="off"
                  onChange={(e) => setReference(e.target.value.replace(/[^A-Za-z0-9]/g, ''))}
                />
              </label>
              <p className="text-body-sm text-muted-foreground">
                Card numbers are never typed or kept here.
              </p>
              <Button
                size="lg"
                className="mt-auto"
                disabled={!canPay}
                onClick={() => void payCard()}
              >
                <Check aria-hidden /> Card approved
              </Button>
            </>
          )}
        </Card>
      </main>
      {approving ? (
        <ApprovalDialog
          title={
            approving.customer.credit?.staff
              ? `${formatMoney(due)} on the staff account of ${approving.customer.name}`
              : `Put ${formatMoney(due)} on ${approving.customer.name}'s account`
          }
          description={orderTitle(order)}
          reason={approving.reason}
          needsApproval
          permission="customers:manage"
          destructive={false}
          confirmLabel="Approve"
          note={`${approving.customer.credit?.staff ? approving.customer.name : 'The guest'} owes this money until they pay. The bill keeps who approved it.`}
          owedBy={
            approving.customer.membershipIds && {
              name: approving.customer.name,
              membershipIds: approving.customer.membershipIds,
            }
          }
          onClose={() => setApproving(null)}
          onConfirm={async (_reason, approval) => {
            await take(account(approving.customer, approval));
            setApproving(null);
          }}
        />
      ) : null}
    </>
  );
}

// ─── split the bill ──────────────────────────────────────────────────────────

type SplitMode = 'seat' | 'item' | 'even';

interface SplitState {
  mode: SplitMode;
  /** Items moved by hand, per mode: line id -> part key (null = shared). */
  moves: Record<SplitMode, Record<string, string | null>>;
  extraSeats: number;
  guests: number;
  ways: number | null;
}

/**
 * How each order's bill is being split, kept on this terminal while it runs, so going to the payment
 * screen and back (or to the order) keeps the seats as arranged. Paid parts are on the server.
 */
const splitMemory = new Map<string, SplitState>();
const freshSplit = (): SplitState => ({
  mode: 'seat',
  moves: { seat: {}, item: {}, even: {} },
  extraSeats: 0,
  guests: 2,
  ways: null,
});

const sharedLabel = (n: number) => (n === 2 ? '½' : `1/${n}`);

export function SplitScreen({
  orderId,
  onBack,
  onPay,
  onReceipt,
}: {
  orderId: string;
  onBack: () => void;
  onPay: (target: BillTarget) => void;
  onReceipt: () => void;
}) {
  const { order, error } = useOrder(orderId, true);
  const [split, setSplit] = useState<SplitState>(() => splitMemory.get(orderId) ?? freshSplit());
  const { mode, moves, extraSeats, guests, ways } = split;
  const update = (change: Partial<SplitState>) =>
    setSplit((st) => {
      const next = { ...st, ...change };
      splitMemory.set(orderId, next);
      return next;
    });
  const [selected, setSelected] = useState<string | null>(null);

  const paidBy = useMemo(
    () => new Map((order?.payments ?? []).flatMap((p) => (p.label ? [[p.label, p]] : []))),
    [order],
  );

  const parts: BillPart[] = useMemo(() => {
    if (!order) return [];
    const live = order.lines.filter((l) => l.status !== 'void');
    const moved = moves[mode];
    if (mode === 'item') {
      const list = Array.from({ length: guests }, (_, i) => ({
        key: `guest:${i + 1}`,
        label: `Guest ${i + 1}`,
      }));
      return splitBill(live, list, (l) => moved[l.id] ?? null);
    }
    const seats = Math.max(1, order.covers, ...live.map((l) => l.seat ?? 0)) + extraSeats;
    const list = Array.from({ length: seats }, (_, i) => ({
      key: `seat:${i + 1}`,
      label: `Seat ${i + 1}`,
    }));
    return splitBill(live, list, (l) =>
      l.id in moved ? (moved[l.id] ?? null) : l.seat ? `seat:${l.seat}` : null,
    );
  }, [order, mode, moves, guests, extraSeats]);

  if (!order) return <Loading title="Split bill" error={error} onBack={onBack} />;

  /** Going back ends the split, unless a part of it is paid. */
  const leave = async () => {
    if (order.status === 'open' && order.payments.length === 0)
      await api.updateOrder(orderId, { split: false }).catch(() => undefined);
    onBack();
  };

  // Equal split: once a part is paid, the number of ways is fixed.
  const paidWays = order.payments
    .map((p) => /^\d+ of (\d+)$/.exec(p.label ?? '')?.[1])
    .find(Boolean);
  const n = paidWays ? Number(paidWays) : (ways ?? Math.max(2, order.covers));
  // Divide what is not covered by payments made another way (e.g. a seat already paid).
  const evenLabel = /^\d+ of \d+$/;
  const paidOtherwise = order.payments
    .filter((p) => !evenLabel.test(p.label ?? ''))
    .reduce((sum, p) => sum + p.amountMinor, 0);
  const evenBase = order.totalMinor - paidOtherwise;
  const even = evenBase > 0 ? splitEvenly(evenBase, n) : [];

  const lockedLines = new Set(
    parts.filter((p) => paidBy.has(p.label)).flatMap((p) => p.items.map((i) => i.lineId)),
  );
  const moveTo = (key: string | null) => {
    if (!selected) return;
    update({ moves: { ...moves, [mode]: { ...moves[mode], [selected]: key } } });
    setSelected(null);
  };

  const payPart = (p: BillPart) =>
    onPay({
      label: p.label,
      amountMinor: Math.min(p.totalMinor, order.balanceMinor),
      netMinor: p.netMinor,
      taxMinor: p.taxMinor,
    });

  return (
    <>
      <Bar title={orderTitle(order)} onBack={() => void leave()} />
      <main className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto p-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-display font-semibold">
            Split bill · {formatMoney(order.totalMinor)}
          </h1>
          <div className="flex items-center gap-2">
            {order.paidMinor > 0 ? (
              <span className="text-body-lg text-muted-foreground">
                Left to pay{' '}
                <strong className="text-foreground">{formatMoney(order.balanceMinor)}</strong>
              </span>
            ) : null}
            <SegmentedControl
              label="Split"
              size="lg"
              value={mode}
              onChange={(v) => {
                update({ mode: v });
                setSelected(null);
              }}
              options={[
                { value: 'seat', label: 'By seat' },
                { value: 'item', label: 'By item' },
                { value: 'even', label: 'Equal split' },
              ]}
            />
          </div>
        </div>

        {order.balanceMinor === 0 ? (
          <div className="flex items-center justify-between rounded-lg bg-success-soft px-2 py-1.5 text-success">
            <span className="text-title-sm font-semibold">The bill is paid in full.</span>
            <Button variant="outline" onClick={onReceipt}>
              <Printer aria-hidden /> Receipt
            </Button>
          </div>
        ) : mode !== 'even' ? (
          <div className="flex items-center gap-1.5 rounded-lg bg-info-soft px-2 py-1.5 text-body-lg">
            <Split className="size-2.5 shrink-0 text-info" aria-hidden />
            <span className="flex-1">
              {selected
                ? 'Now tap the seat that pays for it, or share it.'
                : 'Tap an item, then a seat, to move it. Items without a seat are shared evenly.'}
            </span>
            {selected ? (
              <Button variant="outline" onClick={() => moveTo(null)}>
                Share it
              </Button>
            ) : null}
            <Button
              variant="outline"
              onClick={() =>
                mode === 'item'
                  ? update({ guests: guests + 1 })
                  : update({ extraSeats: extraSeats + 1 })
              }
            >
              <Plus aria-hidden /> {mode === 'item' ? 'Add guest' : 'Add seat'}
            </Button>
          </div>
        ) : (
          <div className="flex items-center gap-1.5 rounded-lg bg-info-soft px-2 py-1.5 text-body-lg">
            <Split className="size-2.5 shrink-0 text-info" aria-hidden />
            <span className="flex-1">
              {paidOtherwise > 0
                ? `The ${formatMoney(evenBase)} not paid another way, shared equally.`
                : 'Everyone pays the same; the cents left over go to the first parts.'}
            </span>
            <div className="flex items-center gap-1" role="group" aria-label="Ways">
              <Button
                variant="outline"
                size="icon"
                aria-label="Fewer ways"
                disabled={!!paidWays || n <= 2}
                onClick={() => update({ ways: n - 1 })}
              >
                <Minus aria-hidden />
              </Button>
              <span className="w-8 text-center text-title-sm font-semibold tabular-nums">
                {n} ways
              </span>
              <Button
                variant="outline"
                size="icon"
                aria-label="More ways"
                disabled={!!paidWays || n >= 20}
                onClick={() => update({ ways: n + 1 })}
              >
                <Plus aria-hidden />
              </Button>
            </div>
          </div>
        )}

        <div className="grid auto-cols-[minmax(240px,1fr)] grid-flow-col gap-2 overflow-x-auto pb-1">
          {mode === 'even'
            ? even.map((p) => (
                <PartColumn
                  key={p.key}
                  label={p.label}
                  totalMinor={p.totalMinor}
                  paid={paidBy.get(p.label)}
                  onPay={() =>
                    onPay({
                      label: p.label,
                      amountMinor: Math.min(p.totalMinor, order.balanceMinor),
                      netMinor: Math.round((order.subtotalMinor * p.totalMinor) / order.totalMinor),
                      taxMinor:
                        p.totalMinor -
                        Math.round((order.subtotalMinor * p.totalMinor) / order.totalMinor),
                    })
                  }
                  canPay={order.balanceMinor > 0}
                />
              ))
            : parts.map((p) => {
                const paid = paidBy.get(p.label);
                const target = !!selected && !paid;
                return (
                  <PartColumn
                    key={p.key}
                    label={p.label}
                    totalMinor={p.totalMinor}
                    paid={paid}
                    canPay={order.balanceMinor > 0 && p.totalMinor > 0}
                    onPay={() => payPart(p)}
                    dropTarget={target}
                    onDrop={() => moveTo(p.key)}
                  >
                    {p.items.map((i) => {
                      const locked = lockedLines.has(i.lineId);
                      return (
                        <button
                          key={i.lineId}
                          type="button"
                          disabled={locked || !!paid}
                          aria-pressed={selected === i.lineId}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelected((s) => (s === i.lineId ? null : i.lineId));
                          }}
                          className={cn(
                            'flex h-6 items-center justify-between gap-1 rounded-lg border bg-background px-1.5 text-left text-body-lg',
                            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                            selected === i.lineId && 'border-primary bg-primary-soft',
                          )}
                        >
                          <span className="truncate">
                            {i.quantity > 1 ? `${i.quantity}× ` : ''}
                            {i.name}
                            {i.sharedBy > 1 ? ` (${sharedLabel(i.sharedBy)})` : ''}
                          </span>
                          <span className="tabular-nums">{formatMoney(i.netMinor)}</span>
                        </button>
                      );
                    })}
                    {p.items.length > 0 ? (
                      <div className="flex h-6 items-center justify-between rounded-lg border bg-background px-1.5 text-body-lg">
                        <span>Tax</span>
                        <span className="tabular-nums">{formatMoney(p.taxMinor)}</span>
                      </div>
                    ) : null}
                  </PartColumn>
                );
              })}
        </div>
      </main>
    </>
  );
}

function PartColumn({
  label,
  totalMinor,
  paid,
  canPay,
  onPay,
  dropTarget = false,
  onDrop,
  children,
}: {
  label: string;
  totalMinor: number;
  paid?: Payment;
  canPay: boolean;
  onPay: () => void;
  dropTarget?: boolean;
  onDrop?: () => void;
  children?: ReactNode;
}) {
  return (
    <section
      aria-label={label}
      className={cn(
        'flex flex-col gap-1 rounded-xl border bg-surface p-2',
        children !== undefined && 'min-h-60',
        dropTarget && 'border-2 border-dashed border-primary',
      )}
    >
      <header className="flex items-center justify-between">
        <h2 className="text-title font-semibold">{label}</h2>
        {paid ? (
          <StatusPill tone="success">Paid</StatusPill>
        ) : (
          <span className="text-title-sm font-semibold tabular-nums">
            {formatMoney(totalMinor)}
          </span>
        )}
      </header>
      {children}
      {dropTarget ? (
        <button
          type="button"
          onClick={onDrop}
          className="flex min-h-10 flex-1 items-center justify-center rounded-lg bg-primary-soft text-body-lg text-primary"
        >
          Move here
        </button>
      ) : (
        <div className="flex-1" />
      )}
      {paid ? (
        <div className="flex h-7 items-center justify-center gap-1 rounded-lg bg-success-soft text-title-sm font-semibold text-success">
          <Check className="size-2.5" aria-hidden /> {methodLabel(paid)} · {timeOf(paid.createdAt)}
        </div>
      ) : (
        <Button size="lg" disabled={!canPay} onClick={onPay}>
          Pay {label.replace(/^(Seat|Guest)/, (m) => m.toLowerCase())}
        </Button>
      )}
    </section>
  );
}

// ─── receipt ─────────────────────────────────────────────────────────────────

export function ReceiptScreen({
  orderId,
  bill = false,
  onDone,
}: {
  orderId: string;
  /** Before payment, from the order: printing it also says that the guests asked for the bill. */
  bill?: boolean;
  onDone: () => void;
}) {
  const title = bill ? 'Bill' : 'Receipt';
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [printing, setPrinting] = useState<{ busy: boolean; note: string | null }>({
    busy: false,
    note: null,
  });
  useEffect(() => {
    let live = true;
    api.receipt(orderId).then(
      (r) => live && setReceipt(r),
      (e: unknown) => live && setError(e instanceof ApiError ? e.message : 'Could not load'),
    );
    return () => {
      live = false;
    };
  }, [orderId]);
  /** This print's own id, until it is out: asked for again after a lost answer, it is no copy. */
  const [printId, setPrintId] = useState(newId);
  const logoUrl = useLogo(receipt?.logoPhotoId);
  if (!receipt) return <Loading title={title} error={error} onBack={onDone} />;

  /**
   * What is on the screen. The server hears of it first: it keeps a second currency's rate, says whether a paid receipt was
   * printed before (COPY), and answers the bill as it is now.
   */
  const browserPrint = async () => {
    const paper = await api.receiptPrinting(orderId, printId);
    setPrintId(newId());
    flushSync(() => {
      setReceipt(paper);
      setPrinting({ busy: false, note: null });
    });
    window.print();
  };
  // On a Relay the bill goes to the venue's receipt printer; without one (or on the cloud) the browser prints.
  const print = async () => {
    setPrinting({ busy: true, note: null });
    try {
      if (bill) await pos.updateOrder(orderId, { billRequested: true });
      if (!relayLink.get().onRelay) return await browserPrint();
      const r = await api.printReceipt(orderId, printId);
      setPrintId(newId());
      setPrinting({ busy: false, note: `Sent to ${r.printers.join(', ')}` });
    } catch (e) {
      const failed = (error: unknown) =>
        setPrinting({
          busy: false,
          note: error instanceof ApiError ? error.message : 'Could not print',
        });
      if (e instanceof ApiError && e.code === 'NO_RECEIPT_PRINTER')
        await browserPrint().catch(failed);
      else if (bill && e instanceof ApiError && e.code === 'ORDER_CLOSED') {
        // Paid on another tablet meanwhile: nothing that says NOT PAID comes out.
        failed(e);
        setReceipt(await api.receipt(orderId).catch(() => receipt));
      } else failed(e);
    }
  };

  return (
    <>
      <Bar title={title} onBack={onDone} />
      <main className="flex min-h-0 flex-1 flex-col items-center gap-2 overflow-auto p-3 print:p-0">
        <ReceiptPaper receipt={receipt} logoUrl={logoUrl} />
        <div className="grid w-full max-w-50 grid-cols-2 gap-1.5 print:hidden">
          <Button variant="outline" size="lg" disabled={printing.busy} onClick={() => void print()}>
            <Printer aria-hidden /> {printing.busy ? 'Printing…' : 'Print'}
          </Button>
          <Button size="lg" onClick={onDone}>
            Done
          </Button>
        </div>
        {printing.note ? (
          <p role="status" className="text-body text-muted-foreground print:hidden">
            {printing.note}
          </p>
        ) : null}
      </main>
    </>
  );
}
