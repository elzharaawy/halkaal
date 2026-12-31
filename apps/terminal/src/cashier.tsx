import {
  dayLabel,
  METHOD_LABEL,
  newId,
  oldDrawerMessage,
  oldDrawerOfflineMessage,
  PAYMENT_CHECK_LABEL,
  PAYMENT_PROBLEMS,
  type CashierScreen as Cashier,
  type PaymentCheckState,
  type PaymentsToCheck,
  type PaymentToCheck,
} from '@tably/domain';
import { Button, Card, cn, StatusPill } from '@tably/ui';
import { AlertTriangle, Check, Eye, EyeOff, Flag, Wallet } from 'lucide-react';
import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, ApiError } from './api';
import { ApprovalDialog } from './approval';
import { Bar, Loading, timeOf } from './payment';
import { formatMoney } from './selection';
import { orderRef, ShellContext, shortName } from './shell';

const POLL_MS = 10_000;

const CHECK_TONE = { to_check: 'warning', confirmed: 'success', problem: 'danger' } as const;

/** Whether somebody checked a payment a waiter took; nothing where nobody has to. */
export function CheckPill({ check }: { check: PaymentCheckState | null | undefined }) {
  return check ? (
    <StatusPill tone={CHECK_TONE[check.status]}>{PAYMENT_CHECK_LABEL[check.status]}</StatusPill>
  ) : null;
}

/** The pill a bill gets for all its payments: a problem first, then one that waits; confirmed ones say nothing more. */
export function billCheck(
  payments: readonly { check?: PaymentCheckState | null }[],
): PaymentCheckState | null {
  const of = (status: PaymentCheckState['status']) =>
    payments.find((p) => p.check?.status === status)?.check ?? null;
  return of('problem') ?? of('to_check');
}

/**
 * On the floor while the drawer of an earlier trading day is open: why no new order starts, and the way to end it.
 * Without the Relay nobody can close it, so it only warns.
 */
export function OldDrawerNotice({
  day,
  offline,
  onDrawer,
}: {
  day: string;
  offline: boolean;
  onDrawer: () => void;
}) {
  return (
    <div
      role="alert"
      aria-label="Drawer from an earlier day"
      className="flex items-center gap-1.5 bg-warning-soft px-2 py-1.5 text-body-lg text-foreground"
    >
      <AlertTriangle className="size-3 shrink-0 text-warning" aria-hidden />
      <span className="min-w-0 flex-1">
        {offline ? oldDrawerOfflineMessage(day) : oldDrawerMessage(day)}
      </span>
      {offline ? null : (
        <Button size="lg" variant="outline" className="bg-surface" onClick={onDrawer}>
          <Wallet aria-hidden /> Cash drawer
        </Button>
      )}
    </div>
  );
}

const Dots = () => (
  <span className="text-muted-foreground">
    <span aria-hidden>••••</span>
    <span className="sr-only">Hidden</span>
  </span>
);

function Sum({
  label,
  detail,
  minor,
  strong = false,
}: {
  label: ReactNode;
  detail?: ReactNode;
  /** Null while hidden. */
  minor: number | null;
  strong?: boolean;
}) {
  return (
    <div
      className={cn(
        'flex items-baseline justify-between gap-2 py-0.5 tabular-nums',
        strong ? 'text-title-sm font-semibold' : 'text-body-lg',
      )}
    >
      <span>
        {label}
        {detail ? (
          <span className="text-body font-normal text-muted-foreground"> · {detail}</span>
        ) : null}
      </span>
      <span>{minor === null ? <Dots /> : formatMoney(minor)}</span>
    </div>
  );
}

const Heading = ({ children }: { children: ReactNode }) => (
  <h2 className="border-b pb-0.5 text-title-sm font-semibold">{children}</h2>
);

const times = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/**
 * The cashier screen: the open drawer, what was taken by each way of paying, cash in and out, and the bills still to be
 * paid. No total is asked for, or shown, until somebody presses Show; leaving the screen hides them again.
 */
export function CashierScreen({
  locationId,
  onBack,
  onDrawer,
  onOpen,
}: {
  locationId: string;
  onBack: () => void;
  onDrawer: () => void;
  onOpen: (orderId: string) => void;
}) {
  const { relayDown } = useContext(ShellContext);
  const [data, setData] = useState<Cashier | null>(null);
  const [shown, setShown] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const load = () =>
      api.cashier(locationId, shown).then(
        (d) => {
          if (!live) return;
          setData(d);
          setError(null);
        },
        (e: unknown) =>
          live && setError(e instanceof ApiError ? e.message : 'Could not load the figures'),
      );
    const first = setTimeout(() => void load(), 0);
    const timer = setInterval(() => void load(), POLL_MS);
    return () => {
      live = false;
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [locationId, shown]);

  if (!data) return <Loading title="Cashier" error={error} onBack={onBack} />;
  // Hidden at once, also while an answer with the figures is still on its way.
  const totals = shown ? data.totals : null;
  const sum = (n: number | null) => (shown ? n : null);
  const s = data.shift;
  return (
    <>
      <Bar title="Cashier" onBack={onBack} />
      <main className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto p-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-display font-semibold">Cashier</h1>
          <Button
            size="lg"
            variant={shown ? 'outline' : 'primary'}
            disabled={relayDown}
            onClick={() => setShown((v) => !v)}
          >
            {shown ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
            {shown ? 'Hide totals' : 'Show totals'}
          </Button>
        </div>
        {error ? (
          <p
            role="alert"
            className="rounded-md bg-danger-soft px-1.5 py-1 text-body-lg text-danger"
          >
            {error}
          </p>
        ) : null}
        <div className="grid items-start gap-2 lg:grid-cols-2">
          <div className="grid gap-2">
            <Card role="region" aria-label="Open shift" className="grid gap-1 p-2.5">
              <div className="flex items-center justify-between gap-1">
                <h2 className="text-title-sm font-semibold">{s ? s.drawerName : 'Open shift'}</h2>
                {!s ? (
                  <StatusPill tone="neutral">No drawer open</StatusPill>
                ) : s.countedAt ? (
                  <StatusPill tone="warning">Counted</StatusPill>
                ) : s.old ? (
                  <StatusPill tone="warning">From {dayLabel(s.day)}</StatusPill>
                ) : (
                  <StatusPill tone="success">Open</StatusPill>
                )}
              </div>
              {s ? (
                <>
                  <p className="text-body-lg text-muted-foreground">
                    Opened {s.old ? `${dayLabel(s.day)}, ` : ''}
                    {timeOf(s.openedAt)} by {shortName(s.openedByName)}
                  </p>
                  <Sum label="Opening float" minor={s.openingFloatMinor} />
                  <Sum
                    label="Should be in the drawer"
                    minor={totals ? totals.expectedMinor : null}
                    strong
                  />
                </>
              ) : (
                <p className="text-body-lg text-muted-foreground">
                  Open the cash drawer to start a shift. Cash payments need one.
                </p>
              )}
              <Button variant="outline" size="lg" className="justify-self-start" onClick={onDrawer}>
                <Wallet aria-hidden /> Cash drawer
              </Button>
            </Card>
            {s ? (
              <Card role="region" aria-label="Payments this shift" className="grid gap-0.5 p-2.5">
                <Heading>Payments this shift</Heading>
                {data.payments.length === 0 ? (
                  <p className="text-body-lg text-muted-foreground">Nothing was paid yet.</p>
                ) : null}
                {data.payments.map((p) => (
                  <Sum
                    key={p.method}
                    label={METHOD_LABEL[p.method]}
                    detail={times(p.count, 'payment')}
                    minor={sum(p.amountMinor)}
                  />
                ))}
                <Sum label="Tips" minor={totals ? totals.tipsMinor : null} />
                {data.refunds.map((r) => (
                  <Sum
                    key={r.method}
                    label={`Refunded, ${METHOD_LABEL[r.method].toLowerCase()}`}
                    detail={times(r.count, 'refund')}
                    minor={r.amountMinor === null ? null : sum(-r.amountMinor)}
                  />
                ))}
                <Sum label="Total taken" minor={totals ? totals.takenMinor : null} strong />
              </Card>
            ) : null}
            {s ? (
              <Card role="region" aria-label="Cash in and out" className="grid gap-0.5 p-2.5">
                <Heading>Cash in and out</Heading>
                {data.movements.length === 0 ? (
                  <p className="text-body-lg text-muted-foreground">No cash went in or out.</p>
                ) : null}
                {data.movements.map((m) => (
                  <Sum
                    key={m.id}
                    label={`${m.kind === 'in' ? 'In' : 'Out'}: ${m.reason}`}
                    detail={`${timeOf(m.createdAt)}, ${shortName(m.createdByName)}`}
                    minor={m.kind === 'in' ? m.amountMinor : -m.amountMinor}
                  />
                ))}
                {data.movements.length > 0 ? (
                  <>
                    <Sum label="Total in" minor={totals ? totals.paidInMinor : null} strong />
                    <Sum label="Total out" minor={totals ? totals.paidOutMinor : null} strong />
                  </>
                ) : null}
              </Card>
            ) : null}
          </div>
          <Card role="region" aria-label="Bills not paid" className="grid gap-1 p-2.5">
            <Heading>Bills not paid</Heading>
            <Sum
              label={times(data.unpaid.length, 'bill')}
              minor={totals ? totals.unpaidMinor : null}
              strong
            />
            {data.unpaid.length === 0 ? (
              <p className="text-body-lg text-muted-foreground">Every bill is paid.</p>
            ) : (
              <ul className="grid gap-1" aria-label="Bills not paid">
                {data.unpaid.map((o) => (
                  <li key={o.orderId}>
                    <button
                      type="button"
                      onClick={() => onOpen(o.orderId)}
                      className="flex w-full items-center gap-1.5 rounded-lg border bg-surface px-1.5 py-1 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block text-title-sm font-semibold">
                          {o.tableName ? `Table ${o.tableName}` : 'Takeaway'}
                          {o.orderNumber > 0 ? ` · ${orderRef(o.orderNumber)}` : ''}
                        </span>
                        <span className="block text-body text-muted-foreground">
                          {[
                            o.waiterName ? shortName(o.waiterName) : null,
                            `opened ${timeOf(o.openedAt)}`,
                            o.paidMinor > 0 ? `${formatMoney(o.paidMinor)} paid` : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </span>
                      {o.billRequestedAt ? (
                        <StatusPill tone="info">Bill asked for</StatusPill>
                      ) : null}
                      <span className="text-title-sm font-semibold tabular-nums">
                        {formatMoney(o.balanceMinor)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </main>
    </>
  );
}

const placeOf = (p: PaymentToCheck) => `${p.tableName ? `Table ${p.tableName}` : 'Takeaway'}`;

/**
 * Payments waiters took, for somebody who may confirm them: is the money in the drawer, is it on the card machine? It is a
 * check only: neither answer changes the payment, the bill or the books.
 */
export function PaymentChecksScreen({
  locationId,
  onBack,
}: {
  locationId: string;
  onBack: () => void;
}) {
  const { relayDown } = useContext(ShellContext);
  const [list, setList] = useState<PaymentsToCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [reporting, setReporting] = useState<PaymentToCheck | null>(null);
  // One id for each answer about a payment: pressed again after a lost answer, it is said once.
  const ids = useRef(new Map<string, string>());
  const idFor = (p: PaymentToCheck, outcome: string) => {
    const key = `${p.id}:${outcome}`;
    const id = ids.current.get(key) ?? newId();
    ids.current.set(key, id);
    return id;
  };

  const load = useCallback(async () => {
    try {
      setList(await api.paymentsToCheck(locationId));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the payments');
    }
  }, [locationId]);
  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const timer = setInterval(() => void load(), POLL_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [load]);
  if (!list) return <Loading title="Check payments" error={error} onBack={onBack} />;

  const confirm = async (p: PaymentToCheck) => {
    setBusy(p.id);
    setError(null);
    setNotice(null);
    try {
      await api.checkPayment(p.id, { id: idFor(p, 'confirmed'), outcome: 'confirmed' });
      setNotice(`${placeOf(p)}, ${formatMoney(p.amountMinor + p.tipMinor)}: confirmed.`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save');
    } finally {
      setBusy(null);
      void load();
    }
  };

  return (
    <>
      <Bar title="Check payments" onBack={onBack} />
      <main className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto p-2.5">
        <div>
          <h1 className="text-display font-semibold">Check payments</h1>
          <p className="text-body-lg text-muted-foreground">
            Payments waiters took. Checking one changes nothing on the bill or in the books.
          </p>
        </div>
        {error ? (
          <p
            role="alert"
            className="rounded-md bg-danger-soft px-1.5 py-1 text-body-lg text-danger"
          >
            {error}
          </p>
        ) : null}
        {notice ? (
          <p role="status" className="text-body-lg text-success">
            {notice}
          </p>
        ) : null}
        {list.payments.length === 0 ? (
          <p className="text-body-lg text-muted-foreground">
            Nothing to check.
            {list.on ? '' : ' This venue does not ask for payments to be checked (set in HQ).'}
          </p>
        ) : (
          <ul className="grid gap-1.5" aria-label="Payments to check">
            {list.payments.map((p) => {
              const last = p.check.checks.at(-1);
              const total = formatMoney(p.amountMinor + p.tipMinor);
              return (
                <li
                  key={p.id}
                  aria-label={`${placeOf(p)}, ${METHOD_LABEL[p.method]} ${total}`}
                  className="flex flex-wrap items-center gap-2 rounded-lg border bg-surface px-2 py-1.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1 text-title-sm font-semibold">
                      {placeOf(p)} · {orderRef(p.orderNumber)}
                      <CheckPill check={p.check} />
                    </div>
                    <div className="text-body text-muted-foreground">
                      {[
                        METHOD_LABEL[p.method],
                        p.reference ? `code ${p.reference}` : null,
                        p.label,
                        `${shortName(p.takenByName)}, ${timeOf(p.createdAt)}`,
                        p.tipMinor > 0 ? `${formatMoney(p.tipMinor)} of it tip` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                    {last ? (
                      <div className="text-body text-danger">
                        {last.note} · {shortName(last.byName)}, {timeOf(last.at)}
                      </div>
                    ) : null}
                  </div>
                  <span className="text-title font-semibold tabular-nums">{total}</span>
                  {p.own ? (
                    <span className="max-w-24 text-body text-muted-foreground">
                      You took this: somebody else checks it.
                    </span>
                  ) : (
                    <div className="flex gap-1">
                      {p.check.status === 'problem' ? null : (
                        <Button
                          variant="outline"
                          size="lg"
                          disabled={relayDown || busy === p.id}
                          onClick={() => {
                            setNotice(null);
                            setReporting(p);
                          }}
                        >
                          <Flag aria-hidden /> Problem
                        </Button>
                      )}
                      <Button
                        size="lg"
                        disabled={relayDown || busy === p.id}
                        onClick={() => void confirm(p)}
                      >
                        <Check aria-hidden />{' '}
                        {p.check.status === 'problem' ? 'Settled, confirm' : 'Confirm'}
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </main>
      {reporting ? (
        <ApprovalDialog
          title="Report a problem"
          description={`${placeOf(reporting)} · ${METHOD_LABEL[reporting.method]} ${formatMoney(
            reporting.amountMinor + reporting.tipMinor,
          )} · ${reporting.takenByName}`}
          reasons={PAYMENT_PROBLEMS}
          needsApproval={false}
          confirmLabel="Report problem"
          note="Shown here and in HQ until somebody confirms the payment. The payment itself stays as it is."
          onClose={() => setReporting(null)}
          onConfirm={async (note) => {
            await api.checkPayment(reporting.id, {
              id: idFor(reporting, 'problem'),
              outcome: 'problem',
              note,
            });
            setNotice(`${placeOf(reporting)}: problem reported.`);
            setReporting(null);
            void load();
          }}
        />
      ) : null}
    </>
  );
}
