import {
  CASH_TOLERANCE_MINOR,
  countResult,
  countTotal,
  DENOMINATIONS,
  formatRate,
  METHOD_LABEL,
  parseMajor,
  toMajor,
  type CountResult,
  type DrawerExpenseCategory,
  type DrawerCount,
  type Shift,
  type ShiftReport,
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
  StatusPill,
} from '@tably/ui';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  BookUser,
  FileText,
  Lock,
  Minus,
  Plus,
  Printer,
} from 'lucide-react';
import { useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, relayLink } from './api';
import { drawer, useQueue } from './offline';
import { ApprovalDialog } from './approval';
import { CreditPaymentDialog } from './guest-credit';
import { DrawerHeld } from './held-bills';
import { approvalText } from './kitchen-feed';
import { Bar, Loading, timeOf } from './payment';
import { formatMoney } from './selection';
import { ShellContext, shortName } from './shell';

const CASH_IN_REASONS = ['Change from the safe', 'Float top-up'] as const;
const CASH_OUT_REASONS = ['Supplier paid in cash', 'Cash to the safe', 'Petty cash'] as const;

const signed = (minor: number) => (minor < 0 ? `−${formatMoney(-minor)}` : formatMoney(minor));

function Row({
  label,
  value,
  strong = false,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  strong?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex justify-between gap-2 tabular-nums',
        strong ? 'text-title font-bold' : 'text-body-lg',
        className,
      )}
    >
      <span>{label}</span>
      <span>{value}</span>
    </div>
  );
}

/** Amount for opening a drawer or moving cash, typed on the keypad. */
function AmountEntry({
  label,
  value,
  onChange,
  quick,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  quick?: number[];
}) {
  return (
    <div className="grid gap-1.5">
      <div className="rounded-lg bg-background px-2 py-1.5 text-right">
        <div className="text-body-lg text-muted-foreground">{label}</div>
        <div className="text-amount-lg font-bold tabular-nums" aria-label={label}>
          {formatMoney(parseMajor(value) ?? 0)}
        </div>
      </div>
      {quick ? (
        <div className="grid grid-cols-3 gap-1.5">
          {quick.map((q) => (
            <Button key={q} variant="outline" size="lg" onClick={() => onChange(toMajor(q))}>
              {formatMoney(q).replace(/\.00$/, '')}
            </Button>
          ))}
        </div>
      ) : null}
      <AmountPad value={value} onChange={onChange} label={`${label} keypad`} />
    </div>
  );
}

type SpentOn = { category: DrawerExpenseCategory; note: string };

/** Cash out: what it was spent on. An expense goes to its category's account; anything else is a plain cash out. */
function ExpenseStep({
  locationId,
  amountMinor,
  onExpense,
  onOther,
  onClose,
}: {
  locationId: string;
  amountMinor: number;
  onExpense: (spent: SpentOn) => void;
  onOther: () => void;
  onClose: () => void;
}) {
  const [categories, setCategories] = useState<DrawerExpenseCategory[] | null>(null);
  const [category, setCategory] = useState<DrawerExpenseCategory | null>(null);
  const [note, setNote] = useState('');
  useEffect(() => {
    let live = true;
    drawer.categories(locationId).then(
      (c) => live && setCategories(c),
      () => live && setCategories([]),
    );
    return () => {
      live = false;
    };
  }, [locationId]);
  return (
    <Modal open onOpenChange={(o) => !o && onClose()}>
      <ModalContent
        title={`Cash out ${formatMoney(amountMinor)}`}
        description="What was it spent on?"
        className="max-w-86 gap-2"
      >
        {categories === null ? (
          <p className="text-body-lg text-muted-foreground">Loading…</p>
        ) : null}
        {categories?.length === 0 ? (
          <p className="text-body-lg text-muted-foreground">
            No expense categories here yet. Add them in HQ, or take the cash out without one.
          </p>
        ) : null}
        <div
          role="radiogroup"
          aria-label="Expense category"
          className="grid max-h-45 grid-cols-2 gap-1 overflow-auto"
        >
          {categories?.map((c) => (
            <button
              key={c.id}
              type="button"
              role="radio"
              aria-checked={c.id === category?.id}
              onClick={() => setCategory(c)}
              className={cn(
                'flex min-h-6 items-center rounded-lg border-2 px-2 text-left text-body-lg transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                c.id === category?.id
                  ? 'border-primary bg-primary-soft'
                  : 'border-border bg-surface hover:bg-muted',
              )}
            >
              {c.name}
            </button>
          ))}
        </div>
        <Input
          aria-label="Note"
          placeholder="Note, e.g. what and from whom (optional)"
          value={note}
          maxLength={120}
          onChange={(e) => setNote(e.target.value)}
        />
        <ModalFooter className="justify-between">
          <Button variant="ghost" size="lg" onClick={onOther}>
            Not an expense
          </Button>
          <Button
            size="lg"
            disabled={!category}
            onClick={() => category && onExpense({ category, note: note.trim() })}
          >
            Next
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/** The cash drawer: open it with a float, then cash in / out, X report and close. */
export function DrawerScreen({
  locationId,
  onBack,
  onClose,
  onReport,
}: {
  locationId: string;
  onBack: () => void;
  onClose: (shiftId: string) => void;
  onReport: (shiftId: string) => void;
}) {
  const { me, relayDown } = useContext(ShellContext);
  const waiting = useQueue().orderIds.includes(`drawer:${locationId}`);
  const offline = relayDown || waiting;
  const [shift, setShift] = useState<Shift | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [float, setFloat] = useState('150');
  const [busy, setBusy] = useState(false);
  const [moving, setMoving] = useState<'in' | 'out' | null>(null);
  const [amount, setAmount] = useState('');
  const [reasonStep, setReasonStep] = useState<'expense' | 'reason' | null>(null);
  const [spent, setSpent] = useState<SpentOn | null>(null);
  const [collecting, setCollecting] = useState(false);
  const [taken, setTaken] = useState<string | null>(null);
  const [held, setHeld] = useState<string | null>(null);
  const stopMoving = () => {
    setReasonStep(null);
    setSpent(null);
    setMoving(null);
    setAmount('');
  };

  const load = useCallback(async () => {
    try {
      setShift(await drawer.current(locationId));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the drawer');
    }
    // Only a Relay has any, and only since its PC was paired again.
    if (relayLink.get().onRelay)
      setHeld((await api.heldBills(locationId).catch(() => null))?.drawer ?? null);
  }, [locationId]);
  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
    // Again when waiting cash has gone out: the Relay's copy is the truth.
  }, [load, waiting]);

  if (shift === undefined) return <Loading title="Cash drawer" error={error} onBack={onBack} />;

  if (shift === null) {
    return (
      <>
        <Bar title="Cash drawer" onBack={onBack} />
        <main className="m-auto flex w-full max-w-50 flex-col gap-2 p-3">
          {held ? <DrawerHeld message={held} /> : null}
          <Card className="grid gap-2 p-3">
            <div>
              <h1 className="text-title font-semibold">Open the cash drawer</h1>
              <p className="text-body-lg text-muted-foreground">
                Count the float into Drawer 1. Cash payments need an open drawer.
              </p>
            </div>
            <AmountEntry
              label="Opening float"
              value={float}
              onChange={setFloat}
              quick={[10_000, 15_000, 20_000]}
            />
            {error ? (
              <p role="alert" className="text-body-lg text-danger">
                {error}
              </p>
            ) : null}
            <Button
              size="lg"
              disabled={busy || relayDown || parseMajor(float) === null}
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  const opened = await api.openShift(locationId, parseMajor(float) ?? 0);
                  await drawer.changed(opened);
                  setShift(opened);
                } catch (e) {
                  setError(e instanceof ApiError ? e.message : 'Could not open the drawer');
                } finally {
                  setBusy(false);
                }
              }}
            >
              Open drawer
            </Button>
          </Card>
        </main>
      </>
    );
  }

  const amountMinor = parseMajor(amount) ?? 0;
  const counted = shift.countedAt !== null;
  return (
    <>
      <Bar title={`Cash drawer · ${shift.drawerName}`} onBack={onBack} />
      <main className="m-auto flex w-full max-w-70 flex-col gap-2 p-3">
        {held ? <DrawerHeld message={held} /> : null}
        <Card className="grid gap-1 p-3" role="region" aria-label="Drawer">
          <div className="flex items-center justify-between">
            <h1 className="text-title font-semibold">{shift.drawerName}</h1>
            {counted ? (
              <StatusPill tone="warning">Counted</StatusPill>
            ) : (
              <StatusPill tone="success">Open</StatusPill>
            )}
          </div>
          <Row
            label="Opened"
            value={`${timeOf(shift.openedAt)} by ${shortName(shift.openedByName)}`}
          />
          <Row label="Opening float" value={formatMoney(shift.openingFloatMinor)} />
          {shift.movements.map((m) => (
            <Row
              key={m.id}
              label={`${m.kind === 'in' ? 'Paid in' : 'Paid out'} (${m.reason})`}
              value={m.kind === 'in' ? formatMoney(m.amountMinor) : signed(-m.amountMinor)}
              className="text-muted-foreground"
            />
          ))}
          <p className="pt-1 text-body text-muted-foreground">
            {counted
              ? 'The drawer has been counted. Close the shift to take cash again.'
              : 'The expected cash stays hidden until the drawer is counted at close.'}
          </p>
          {offline ? (
            <p className="text-body text-warning">
              Working offline: cash in and out is kept on this tablet and sent when the Relay is
              back. Counting, closing and reports need the Relay.
            </p>
          ) : null}
        </Card>
        {error ? (
          <p role="alert" className="text-body-lg text-danger">
            {error}
          </p>
        ) : null}
        {taken ? (
          <p role="status" className="text-body-lg text-success">
            {taken}
          </p>
        ) : null}
        <div className="grid grid-cols-2 gap-1.5">
          <Button
            variant="outline"
            size="lg"
            className="col-span-2"
            // Not on a tablet cut off from its Relay: it does not know what they owe.
            disabled={counted || offline}
            onClick={() => {
              setTaken(null);
              setCollecting(true);
            }}
          >
            <BookUser aria-hidden /> Guest pays what they owe
          </Button>
          <Button variant="outline" size="lg" disabled={counted} onClick={() => setMoving('in')}>
            <ArrowDownToLine aria-hidden /> Cash in
          </Button>
          <Button variant="outline" size="lg" disabled={counted} onClick={() => setMoving('out')}>
            <ArrowUpFromLine aria-hidden /> Cash out
          </Button>
          {/* Blind count: before the count only a manager may see the drawer's cash. */}
          <Button
            variant="outline"
            size="lg"
            disabled={offline || (!counted && !me?.canManageShifts)}
            title={!counted && !me?.canManageShifts ? 'A manager runs the X report' : undefined}
            onClick={() => onReport(shift.id)}
          >
            <FileText aria-hidden /> X report
          </Button>
          <Button size="lg" disabled={offline} onClick={() => onClose(shift.id)}>
            <Lock aria-hidden /> Close shift
          </Button>
        </div>
      </main>

      {collecting ? (
        <CreditPaymentDialog
          locationId={locationId}
          shiftId={shift.id}
          onPaid={(updated, text) => {
            void drawer.changed(updated);
            setShift(updated);
            setTaken(text);
            setCollecting(false);
          }}
          onClose={() => setCollecting(false)}
        />
      ) : null}
      <Modal
        open={moving !== null && reasonStep === null}
        onOpenChange={(o) => {
          if (!o) stopMoving();
        }}
      >
        <ModalContent title={moving === 'in' ? 'Cash in' : 'Cash out'} className="max-w-50">
          <AmountEntry label="Amount" value={amount} onChange={setAmount} />
          <ModalFooter>
            <Button variant="ghost" size="lg" onClick={stopMoving}>
              Cancel
            </Button>
            <Button
              size="lg"
              disabled={amountMinor <= 0}
              onClick={() => setReasonStep(moving === 'out' ? 'expense' : 'reason')}
            >
              Next
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
      {moving === 'out' && reasonStep === 'expense' ? (
        <ExpenseStep
          locationId={locationId}
          amountMinor={amountMinor}
          onExpense={(s) => {
            setSpent(s);
            setReasonStep('reason');
          }}
          onOther={() => setReasonStep('reason')}
          onClose={stopMoving}
        />
      ) : null}
      {moving && reasonStep === 'reason' ? (
        <ApprovalDialog
          title={`${moving === 'in' ? 'Cash in' : spent ? 'Expense' : 'Cash out'} ${formatMoney(amountMinor)}`}
          description={shift.drawerName}
          reasons={moving === 'in' ? CASH_IN_REASONS : CASH_OUT_REASONS}
          reason={spent ? [spent.category.name, spent.note].filter(Boolean).join(' · ') : undefined}
          note={
            spent
              ? 'Posted to the ledger as an expense and taken off the expected cash.'
              : undefined
          }
          destructive={!spent}
          offline={offline}
          permission="shifts:manage"
          needsApproval={moving === 'out' && (offline || !me?.canManageShifts)}
          confirmLabel={
            moving === 'in'
              ? 'Put cash in'
              : spent
                ? 'Record expense'
                : me?.canManageShifts && !offline
                  ? 'Take cash out'
                  : 'Approve cash out'
          }
          onClose={stopMoving}
          onConfirm={async (reason, approval, commandId) => {
            const updated = await drawer.move(locationId, shift, {
              kind: moving,
              amountMinor,
              reason: spent ? spent.note : reason,
              category: spent?.category ?? null,
              label: `${moving === 'in' ? 'Cash in' : spent ? 'Expense' : 'Cash out'} ${formatMoney(amountMinor)} (${reason})`,
              approval: approval ?? null,
              commandId,
            });
            setShift(updated);
            stopMoving();
          }}
        />
      ) : null}
    </>
  );
}

function CountRow({
  label,
  minor,
  value,
  onChange,
}: {
  label: string;
  minor: number;
  value: number;
  onChange: (n: number) => void;
}) {
  return (
    <div className="flex items-center gap-1.5 border-t py-1">
      <span className="w-8 text-title-sm font-semibold">{label}</span>
      <div className="flex items-center gap-0.5" role="group" aria-label={`${label} count`}>
        <Button
          variant="outline"
          className="size-5 p-0"
          aria-label={`Fewer ${label}`}
          disabled={value <= 0}
          onClick={() => onChange(value - 1)}
        >
          <Minus aria-hidden />
        </Button>
        <input
          aria-label={`${label} pieces`}
          inputMode="numeric"
          value={String(value)}
          onChange={(e) =>
            onChange(Math.min(100_000, Number(e.target.value.replace(/\D/g, '')) || 0))
          }
          className="h-5 w-7 rounded-md border bg-surface text-center text-title-sm tabular-nums focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        />
        <Button
          variant="outline"
          className="size-5 p-0"
          aria-label={`More ${label}`}
          onClick={() => onChange(value + 1)}
        >
          <Plus aria-hidden />
        </Button>
      </div>
      <span className="ml-auto text-body-lg tabular-nums">{formatMoney(minor * value)}</span>
    </div>
  );
}

/** Close shift (design: terminal-08-close-shift): blind count, then expected vs counted. */
export function CloseShiftScreen({
  shiftId,
  onBack,
  onClosed,
}: {
  shiftId: string;
  onBack: () => void;
  onClosed: (shiftId: string) => void;
}) {
  const { me } = useContext(ShellContext);
  const [shift, setShift] = useState<Shift | null>(null);
  const [count, setCount] = useState<DrawerCount>({});
  const [result, setResult] = useState<CountResult | null>(null);
  // The X report (cash breakdown, card totals) can only be read once the drawer is counted.
  const [report, setReport] = useState<ShiftReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [approving, setApproving] = useState<'close' | 'recount' | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      const s = await api.shift(shiftId);
      // Already counted (e.g. the terminal reloaded): show that count.
      const done = countResult(s);
      const r = done ? await api.shiftReport(shiftId) : null;
      if (!live) return;
      setShift(s);
      setCount(s.countDetail ?? {});
      setResult(done);
      setReport(r);
    })().catch(
      (e: unknown) => live && setError(e instanceof ApiError ? e.message : 'Could not load'),
    );
    return () => {
      live = false;
    };
  }, [shiftId]);
  if (!shift) return <Loading title="Close shift" error={error} onBack={onBack} />;

  const counted = countTotal(count);
  // After a count the expected cash has been seen: counting again needs a manager.
  const recount = shift.countedAt !== null;
  const set = (minor: number, n: number) => {
    setCount((c) => ({ ...c, [String(minor)]: n }));
    setResult(null);
  };

  const submit = async (approval?: Parameters<typeof api.countShift>[2]) => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.countShift(shiftId, count, approval);
      const [latest, x] = await Promise.all([api.shift(shiftId), api.shiftReport(shiftId)]);
      await drawer.changed(latest);
      setResult(r);
      setShift(latest);
      setReport(x);
      setApproving(null);
    } catch (e) {
      // The approval dialog shows its own errors.
      if (approval) throw e;
      setError(e instanceof ApiError ? e.message : 'Could not check the count');
    } finally {
      setBusy(false);
    }
  };

  const close = async (approval?: Parameters<typeof api.closeShift>[1]) => {
    const closed = await api.closeShift(shiftId, approval);
    await drawer.changed(closed.shift);
    onClosed(closed.shift.id);
  };

  const breakdown = report?.shift;
  const card = report?.payments.find((p) => p.method === 'card');
  const outside = result?.needsApproval ?? false;
  return (
    <>
      <Bar title={`Close shift · ${shift.drawerName}`} onBack={onBack} />
      <main className="flex min-h-0 flex-1 gap-2 overflow-auto p-2.5">
        <Card className="flex min-w-0 flex-1 flex-col p-2.5" aria-label="Count the drawer">
          <div className="flex items-baseline justify-between gap-2 pb-1">
            <h1 className="text-title font-semibold">Count the drawer</h1>
            <span className="text-body text-muted-foreground">
              Blind count · expected amount hidden until you submit
            </span>
          </div>
          {DENOMINATIONS.map((d) => (
            <CountRow
              key={d.minor}
              label={d.label}
              minor={d.minor}
              value={count[String(d.minor)] ?? 0}
              onChange={(n) => set(d.minor, n)}
            />
          ))}
        </Card>

        <div className="flex w-66 shrink-0 flex-col gap-2">
          <Card className="grid gap-0.75 p-2.5" role="region" aria-label="Shift summary">
            <h2 className="text-title-sm font-semibold">Shift summary</h2>
            <Row
              label="Opened"
              value={`${timeOf(shift.openedAt)} by ${shortName(shift.openedByName)}`}
            />
            <Row label="Opening float" value={formatMoney(shift.openingFloatMinor)} />
            {result && breakdown ? (
              <>
                <Row label="Cash sales" value={formatMoney(breakdown.cashSalesMinor ?? 0)} />
                {(breakdown.cashTipsMinor ?? 0) > 0 ? (
                  <Row label="Cash tips" value={formatMoney(breakdown.cashTipsMinor ?? 0)} />
                ) : null}
                {(breakdown.cashRefundsMinor ?? 0) > 0 ? (
                  <Row label="Cash refunds" value={signed(-(breakdown.cashRefundsMinor ?? 0))} />
                ) : null}
                {shift.movements.map((m) => (
                  <Row
                    key={m.id}
                    label={`${m.kind === 'in' ? 'Paid in' : 'Paid out'} (${m.reason.toLowerCase()})`}
                    value={m.kind === 'in' ? formatMoney(m.amountMinor) : signed(-m.amountMinor)}
                  />
                ))}
                <div className="my-0.5 border-t" />
                <Row label="Expected in drawer" value={formatMoney(result.expectedMinor)} strong />
              </>
            ) : null}
            <Row label="Counted" value={formatMoney(counted)} strong />
          </Card>

          {result ? (
            <Card
              role="status"
              className={cn(
                'grid gap-0.5 border-0 p-2.5',
                outside ? 'bg-warning-soft' : 'bg-success-soft',
              )}
            >
              <div
                className={cn(
                  'flex justify-between text-title font-bold tabular-nums',
                  outside ? 'text-warning' : 'text-success',
                )}
              >
                <span>Over / short</span>
                <span aria-label="Over or short">
                  {result.differenceMinor > 0 ? '+' : ''}
                  {signed(result.differenceMinor)}
                </span>
              </div>
              <p className="text-body-lg">
                {outside
                  ? `Outside the ${formatMoney(CASH_TOLERANCE_MINOR)} tolerance. A manager must confirm before the shift closes.`
                  : `Within the ${formatMoney(CASH_TOLERANCE_MINOR)} tolerance.`}
              </p>
            </Card>
          ) : null}

          {result && report ? (
            <Card className="grid gap-0.75 p-2.5" role="region" aria-label="Card and other tenders">
              <h2 className="text-title-sm font-semibold">Card and other tenders</h2>
              <Row
                label="Card (card machine)"
                value={formatMoney((card?.amountMinor ?? 0) + (card?.tipMinor ?? 0))}
              />
              <Row label="Tips (all tenders)" value={formatMoney(report.tipsMinor)} />
            </Card>
          ) : null}

          {error ? (
            <p role="alert" className="text-body-lg text-danger">
              {error}
            </p>
          ) : null}
          <div className="mt-auto grid grid-cols-2 gap-1.5">
            {result ? (
              <>
                <Button variant="outline" size="lg" onClick={() => setResult(null)}>
                  Recount
                </Button>
                <Button
                  size="lg"
                  disabled={busy}
                  onClick={() => {
                    if (outside && !me?.canManageShifts) setApproving('close');
                    else
                      void close().catch((e: unknown) =>
                        setError(e instanceof ApiError ? e.message : 'Could not close the shift'),
                      );
                  }}
                >
                  Close shift
                </Button>
              </>
            ) : (
              <Button
                size="lg"
                className="col-span-2"
                disabled={busy}
                onClick={() => {
                  if (recount && !me?.canManageShifts) setApproving('recount');
                  else void submit();
                }}
              >
                {recount ? 'Submit recount' : 'Submit count'}
              </Button>
            )}
          </div>
        </div>
      </main>
      {approving === 'recount' ? (
        <ApprovalDialog
          title={`Recount ${shift.drawerName}`}
          description={`new count ${formatMoney(counted)}`}
          reasons={['Miscounted', 'Found more cash', 'Notes stuck together']}
          needsApproval
          permission="shifts:manage"
          confirmLabel="Approve recount"
          note="The expected cash has been shown, so a manager approves the recount. The new count replaces the first."
          onClose={() => setApproving(null)}
          onConfirm={async (_reason, approval) => submit(approval)}
        />
      ) : null}
      {approving === 'close' && result ? (
        <ApprovalDialog
          title={`Close with ${signed(result.differenceMinor)} ${result.differenceMinor < 0 ? 'short' : 'over'}`}
          description={shift.drawerName}
          reasons={['Counted twice', 'Cash went to the safe', 'Unexplained difference']}
          needsApproval
          permission="shifts:manage"
          confirmLabel="Approve and close"
          onClose={() => setApproving(null)}
          onConfirm={async (_reason, approval) => close(approval)}
        />
      ) : null}
    </>
  );
}

/** X report (shift open) or Z report (closed), printable like a receipt. */
export function ShiftReportScreen({ shiftId, onDone }: { shiftId: string; onDone: () => void }) {
  const [report, setReport] = useState<ShiftReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api.shiftReport(shiftId).then(
      (r) => live && setReport(r),
      (e: unknown) => live && setError(e instanceof ApiError ? e.message : 'Could not load'),
    );
    return () => {
      live = false;
    };
  }, [shiftId]);
  if (!report) return <Loading title="Report" error={error} onBack={onDone} />;

  const s = report.shift;
  const when = (iso: string) =>
    new Date(iso).toLocaleString('en-US', {
      timeZone: report.timezone,
      dateStyle: 'medium',
      timeStyle: 'short',
      hourCycle: 'h23',
    });
  const section = (title: string, children: ReactNode) => (
    <section className="grid gap-0.5 border-t border-dashed pt-1" aria-label={title}>
      <h2 className="text-body font-semibold uppercase text-muted-foreground">{title}</h2>
      {children}
    </section>
  );
  const line = (label: ReactNode, value: ReactNode, className?: string) => (
    <div className={cn('flex justify-between gap-2 tabular-nums', className)}>
      <span>{label}</span>
      <span>{value}</span>
    </div>
  );

  return (
    <>
      <Bar title={`${report.kind} report`} onBack={onDone} />
      <main className="flex min-h-0 flex-1 flex-col items-center gap-2 overflow-auto p-3 print:p-0">
        <article
          aria-label={`${report.kind} report`}
          className="flex w-full max-w-56 flex-col gap-1.5 rounded-lg border bg-surface p-3 text-body-lg print:max-w-none print:border-0 print:p-0"
        >
          <header className="text-center">
            <h1 className="text-title font-bold">
              {report.kind} report · {s.drawerName}
            </h1>
            <div className="text-body text-muted-foreground">
              {report.businessName} · {report.locationName}
            </div>
            <div className="text-body text-muted-foreground">
              {when(report.from)} – {when(report.to)}
            </div>
            {report.kind === 'X' ? (
              <div className="text-body text-muted-foreground">
                Shift still open: figures so far
              </div>
            ) : null}
          </header>
          {section(
            'Sales',
            <>
              {line('Bills paid', `${report.orders} · ${report.covers} covers`)}
              {line('Net sales (before tax)', formatMoney(report.netSalesMinor))}
              {report.taxes.map((t) => (
                <div key={t.ratePpm}>
                  {line(`Tax ${formatRate(t.ratePpm)}`, formatMoney(t.taxMinor))}
                </div>
              ))}
              {line('Gross sales', formatMoney(report.grossSalesMinor), 'font-semibold')}
              {line('Tips', formatMoney(report.tipsMinor))}
            </>,
          )}
          {section(
            'Payments',
            report.payments.map((p) => (
              <div key={p.method}>
                {line(`${METHOD_LABEL[p.method]} · ${p.count}`, formatMoney(p.amountMinor))}
                {p.tipMinor > 0
                  ? line('  tips', formatMoney(p.tipMinor), 'pl-2 text-muted-foreground')
                  : null}
              </div>
            )),
          )}
          {section(
            'Refunds',
            <>
              {report.refunds.byMethod
                .filter((r) => r.count > 0)
                .map((r) => (
                  <div key={r.method}>
                    {line(`${METHOD_LABEL[r.method]} · ${r.count}`, signed(-r.amountMinor))}
                  </div>
                ))}
              {line(
                `Refunds · ${report.refunds.count}`,
                signed(-report.refunds.amountMinor),
                'font-semibold',
              )}
              {report.refunds.taxMinor > 0
                ? line(
                    '  of which tax',
                    signed(-report.refunds.taxMinor),
                    'pl-2 text-muted-foreground',
                  )
                : null}
            </>,
          )}
          {section(
            'Voids',
            <>
              {report.voids.lines.map((v, i) => (
                <div key={i}>
                  {line(`${v.quantity} × ${v.name}`, formatMoney(v.amountMinor))}
                  <div className="pl-2 text-body text-muted-foreground">
                    {v.reason}
                    {approvalText(v)}
                  </div>
                </div>
              ))}
              {line(
                `Voids · ${report.voids.count}`,
                formatMoney(report.voids.amountMinor),
                'font-semibold',
              )}
            </>,
          )}
          {report.comps.count > 0
            ? section(
                'Complimentary (not in sales)',
                <>
                  {report.comps.lines.map((c, i) => (
                    <div key={i}>
                      {line(`${c.quantity} × ${c.name}`, formatMoney(c.amountMinor))}
                      <div className="pl-2 text-body text-muted-foreground">
                        {c.reason}
                        {c.approvedByName ? ` · approved by ${c.approvedByName}` : ''}
                      </div>
                    </div>
                  ))}
                  {line(
                    `Complimentary · ${report.comps.count}`,
                    formatMoney(report.comps.amountMinor),
                    'font-semibold',
                  )}
                </>,
              )
            : null}
          {report.discounts?.length
            ? section(
                'Discounts (already off the sales)',
                <>
                  {report.discounts.map((d, i) => (
                    <div key={i}>
                      {line(d.item ? `${d.name} on ${d.item}` : d.name, formatMoney(d.amountMinor))}
                      <div className="pl-2 text-body text-muted-foreground">
                        {d.byName}
                        {d.approvedByName ? ` · approved by ${d.approvedByName}` : ''}
                      </div>
                    </div>
                  ))}
                  {line(
                    `Discounts · ${report.discounts.length}`,
                    formatMoney(report.discounts.reduce((n, d) => n + d.amountMinor, 0)),
                    'font-semibold',
                  )}
                </>,
              )
            : null}
          {section(
            'Cash drawer',
            <>
              {line('Opening float', formatMoney(s.openingFloatMinor))}
              {line('Cash sales', formatMoney(s.cashSalesMinor ?? 0))}
              {line('Cash tips', formatMoney(s.cashTipsMinor ?? 0))}
              {line('Cash refunds', signed(-(s.cashRefundsMinor ?? 0)))}
              {line('Paid in', formatMoney(s.paidInMinor))}
              {line('Paid out', signed(-s.paidOutMinor))}
              {report.kind === 'Z' ? (
                <>
                  {line('Expected', formatMoney(s.expectedMinor ?? 0), 'font-semibold')}
                  {line('Counted', formatMoney(s.countedMinor ?? 0), 'font-semibold')}
                  {line(
                    'Over / short',
                    `${(s.differenceMinor ?? 0) > 0 ? '+' : ''}${signed(s.differenceMinor ?? 0)}`,
                    cn(
                      'font-bold',
                      Math.abs(s.differenceMinor ?? 0) > CASH_TOLERANCE_MINOR ? 'text-warning' : '',
                    ),
                  )}
                  {line(
                    'Closed',
                    `${s.closedByName ?? ''}${s.closeApprovedByName ? `, approved by ${s.closeApprovedByName}` : ''}`,
                    'text-muted-foreground',
                  )}
                </>
              ) : null}
            </>,
          )}
        </article>
        <div className="grid w-full max-w-56 grid-cols-2 gap-1.5 print:hidden">
          <Button variant="outline" size="lg" onClick={() => window.print()}>
            <Printer aria-hidden /> Print
          </Button>
          <Button size="lg" onClick={onDone}>
            Done
          </Button>
        </div>
      </main>
    </>
  );
}
