import {
  creditProblems,
  creditProblemText,
  formatMinor,
  newId,
  parseMajor,
  toMajor,
  type Order,
  type PosCustomer,
  type Shift,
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
import { Search, UserPlus } from 'lucide-react';
import { useContext, useEffect, useState } from 'react';
import { api, ApiError } from './api';
import { ShellContext } from './shell';

/** "Dana" of "Dana Whitfield"; a company keeps its whole name. */
const shortOf = (c: Pick<PosCustomer, 'name' | 'isCompany'>) =>
  c.isCompany ? c.name : (c.name.split(' ')[0] ?? c.name);

/** Why this amount needs a manager's PIN, as a sentence; null when staff may put it on the account themselves. */
export function creditReason(c: PosCustomer, amountMinor: number): string | null {
  if (!c.credit) return null;
  const { credit } = c;
  const why = creditProblems(credit, amountMinor).map((p) => creditProblemText(p, credit));
  if (why.length === 0) return null;
  const text = why.join(', and ');
  return `${text[0]!.toUpperCase()}${text.slice(1)}.`;
}

/** Why nobody at the till can put this amount on a staff account; null when a manager's yes is all it needs. */
export function staffRefusal(c: PosCustomer, amountMinor: number): string | null {
  const { credit } = c;
  if (!credit?.staff) return null;
  const { state, shown } = credit.staff;
  if (state === 'off') return 'Staff credit is off: nothing goes on this account.';
  if (state === 'left') return 'They no longer work here: nothing goes on this account.';
  // Without the numbers the server answers.
  if (!shown) return null;
  if (credit.hold) return 'This staff account is on hold. It can be taken off hold in HQ.';
  if (credit.owedMinor + amountMinor > credit.limitMinor)
    return `This goes over the ${formatMinor(credit.limitMinor)} limit. It can be raised in HQ.`;
  return null;
}

type Me = { membershipId: string; canCredit: boolean } | null;
const isOwn = (c: PosCustomer, me: Me) =>
  me !== null && (c.membershipIds?.includes(me.membershipId) ?? false);

/** Why a manager's PIN is asked before this goes on the account; null when whoever is signed in may do it. */
export function creditNeedsPin(c: PosCustomer, amountMinor: number, me: Me): string | null {
  if (me?.canCredit && !isOwn(c, me)) return null;
  return c.credit?.staff
    ? 'A manager approves every bill on a staff account.'
    : creditReason(c, amountMinor);
}

/** Customers as someone types; the answer to an older search never replaces a newer one's. */
function useCustomers(locationId: string, q: string, credit: boolean) {
  const [found, setFound] = useState<PosCustomer[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(
      () =>
        void api.customers(locationId, q, credit).then(
          (r) => {
            if (!live) return;
            setFound(r.customers);
            setError(null);
          },
          (e: unknown) =>
            live && setError(e instanceof ApiError ? e.message : 'Could not load customers'),
        ),
      q ? 200 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [locationId, q, credit]);
  return { found, error };
}

function CustomerPicker({
  locationId,
  credit,
  initial = '',
  selected,
  onSelect,
}: {
  locationId: string;
  /** Only customers with an account. */
  credit: boolean;
  initial?: string;
  selected: PosCustomer | null;
  onSelect: (c: PosCustomer) => void;
}) {
  const [q, setQ] = useState(initial);
  const { found, error } = useCustomers(locationId, q.trim(), credit);
  const detail = (c: PosCustomer) =>
    credit && c.credit?.staff && !c.credit.staff.shown
      ? 'Staff account'
      : credit && c.credit?.hold
        ? c.credit.staff
          ? 'On hold'
          : 'On hold: ask a manager'
        : [
            c.phoneEnd ? `Phone ends ${c.phoneEnd}` : null,
            credit && c.credit
              ? c.credit.owedMinor < 0
                ? `${formatMinor(-c.credit.owedMinor)} in credit`
                : `owes ${formatMinor(c.credit.owedMinor)}`
              : null,
          ]
            .filter(Boolean)
            .join(' · ') || 'No phone';
  return (
    <>
      <div className="relative">
        <Search
          className="pointer-events-none absolute left-1.5 top-1/2 size-2.5 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <Input
          type="search"
          aria-label="Search customers"
          placeholder="Name or phone"
          value={q}
          maxLength={80}
          autoComplete="off"
          onChange={(e) => setQ(e.target.value)}
          className="h-7 pl-5 text-body-lg"
        />
      </div>
      {error ? (
        <p role="alert" className="text-body-lg text-danger">
          {error}
        </p>
      ) : null}
      {found?.length === 0 ? (
        <p className="text-body-lg text-muted-foreground">
          {q.trim() ? 'Nobody found.' : credit ? 'No accounts yet.' : 'No customers yet.'}{' '}
          {credit ? 'Accounts are opened in HQ.' : 'Add them with New customer.'}
        </p>
      ) : null}
      <div role="radiogroup" aria-label="Customers" className="grid min-h-0 gap-1 overflow-y-auto">
        {found?.map((c) => (
          <button
            key={c.id}
            type="button"
            role="radio"
            aria-checked={selected?.id === c.id}
            onClick={() => onSelect(c)}
            className={cn(
              'flex min-h-7 items-center gap-1 rounded-lg border-2 px-2 py-1 text-left transition-colors',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
              selected?.id === c.id
                ? 'border-primary bg-primary-soft'
                : 'border-border bg-surface hover:bg-muted',
            )}
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate text-body-lg font-semibold">{c.name}</span>
              <span className="block truncate text-body text-muted-foreground">{detail(c)}</span>
            </span>
            {credit && c.credit?.staff ? <StatusPill tone="info">Staff</StatusPill> : null}
            {credit && c.credit?.hold ? <StatusPill tone="danger">On hold</StatusPill> : null}
          </button>
        ))}
      </div>
    </>
  );
}

/** The right side of the payment screen for guest credit: whose account, and what it comes to. */
export function AccountPanel({
  order,
  amountMinor,
  canPay,
  onPay,
}: {
  order: Order;
  amountMinor: number;
  canPay: boolean;
  onPay: (c: PosCustomer) => void;
}) {
  const { me } = useContext(ShellContext);
  const [customer, setCustomer] = useState<PosCustomer | null>(null);
  const credit = customer?.credit ?? null;
  const refusal = customer ? staffRefusal(customer, amountMinor) : null;
  const reason = customer
    ? credit?.staff
      ? creditNeedsPin(customer, amountMinor, me)
      : creditReason(customer, amountMinor)
    : null;
  const left = credit ? credit.limitMinor - credit.owedMinor - amountMinor : 0;
  return (
    <Card className="flex w-58 shrink-0 flex-col gap-1.5 p-2.5" aria-label="Guest credit">
      <h2 className="text-title font-semibold">Whose account?</h2>
      <CustomerPicker
        locationId={order.locationId}
        credit
        initial={order.customerName ?? ''}
        selected={customer}
        onSelect={setCustomer}
      />
      {credit && credit.staff?.shown !== false ? (
        <dl className="grid grid-cols-[1fr_auto] gap-y-1 rounded-lg bg-background px-2 py-1.5 text-body-lg tabular-nums">
          <dt className="text-muted-foreground">Owes now</dt>
          <dd className="text-right">{formatMinor(credit.owedMinor)}</dd>
          <dt className="text-muted-foreground">This bill</dt>
          <dd className="text-right">{formatMinor(amountMinor)}</dd>
          <dt className="text-muted-foreground">Limit</dt>
          <dd className="text-right">{formatMinor(credit.limitMinor)}</dd>
          <dt className="border-t pt-1 text-title-sm font-semibold">
            {left < 0 ? 'Over the limit by' : 'Left after this'}
          </dt>
          <dd
            className={cn(
              'border-t pt-1 text-right text-title-sm font-semibold',
              left < 0 && 'text-danger',
            )}
          >
            {formatMinor(Math.abs(left))}
          </dd>
        </dl>
      ) : null}
      {refusal ? (
        <p role="alert" className="rounded-lg bg-danger-soft px-2 py-1 text-body text-danger">
          {refusal}
        </p>
      ) : reason ? (
        <p className="rounded-lg bg-warning-soft px-2 py-1 text-body text-warning">
          {reason}
          {credit?.staff ? '' : ' A manager must approve it.'}
        </p>
      ) : null}
      <Button
        size="lg"
        className="mt-auto"
        disabled={!canPay || !customer || refusal !== null}
        onClick={() => customer && onPay(customer)}
      >
        {customer
          ? `Put ${formatMinor(amountMinor)} on ${shortOf(customer)}'s account`
          : 'Choose an account'}
      </Button>
    </Card>
  );
}

/** Whose bill it is: the customer's visits and spending in HQ count from it. */
export function CustomerDialog({
  order,
  onChoose,
  onClose,
}: {
  /** An open order, or one that is not placed yet. */
  order: Pick<Order, 'locationId' | 'customerId'>;
  onChoose: (c: Pick<PosCustomer, 'id' | 'name'> | null) => void;
  onClose: () => void;
}) {
  const [customer, setCustomer] = useState<PosCustomer | null>(null);
  const [adding, setAdding] = useState(false);
  if (adding)
    return (
      <NewCustomerDialog
        locationId={order.locationId}
        onAdded={onChoose}
        onBack={() => setAdding(false)}
        onClose={onClose}
      />
    );
  return (
    <Modal open onOpenChange={(o) => !o && onClose()}>
      <ModalContent
        title="Whose bill is it?"
        description="The visit and what they spend count for this customer in HQ. Nothing is charged to them."
        className="max-w-70 gap-1.5"
      >
        <div className="flex h-60 flex-col gap-1.5">
          <CustomerPicker
            locationId={order.locationId}
            credit={false}
            selected={customer}
            onSelect={setCustomer}
          />
        </div>
        <Button variant="outline" size="lg" onClick={() => setAdding(true)}>
          <UserPlus aria-hidden /> New customer
        </Button>
        <ModalFooter>
          {order.customerId ? (
            <Button variant="outline" size="lg" onClick={() => onChoose(null)}>
              Take the name off
            </Button>
          ) : null}
          <Button variant="ghost" size="lg" onClick={onClose}>
            Cancel
          </Button>
          <Button size="lg" disabled={!customer} onClick={() => customer && onChoose(customer)}>
            Add to the bill
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/** Somebody new at the till: a name and a phone number, once they agreed. The bill is theirs straight away. */
function NewCustomerDialog({
  locationId,
  onAdded,
  onBack,
  onClose,
}: {
  locationId: string;
  onAdded: (c: PosCustomer) => void;
  onBack: () => void;
  onClose: () => void;
}) {
  // One id for this form: pressed twice, or again after a lost answer, it adds one customer.
  const [id] = useState(() => newId());
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [known, setKnown] = useState<PosCustomer | null>(null);
  const ready = name.trim() !== '' && phone.replace(/\D/g, '').length >= 7 && consent;
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.addCustomer(locationId, { id, name, phone, consent: true });
      if (r.existing) setKnown(r.customer);
      else onAdded(r.customer);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not add the customer');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onOpenChange={(o) => !o && onClose()}>
      <ModalContent
        title="New customer"
        description="They are added to this bill and to Customers in HQ. Guest credit is opened in HQ."
        className="max-w-70 gap-1.5"
      >
        {known ? (
          <p role="status" className="rounded-lg bg-info-soft px-2 py-1.5 text-body-lg text-info">
            {known.name} is already a customer with this phone number. Nobody was added.
          </p>
        ) : (
          <form
            id="new-customer"
            className="grid gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (ready && !busy) void save();
            }}
          >
            <label className="grid gap-0.5 text-body-lg">
              Name
              <Input
                value={name}
                maxLength={80}
                autoComplete="off"
                onChange={(e) => setName(e.target.value)}
                className="h-7 text-body-lg"
              />
            </label>
            <label className="grid gap-0.5 text-body-lg">
              Phone
              <Input
                type="tel"
                inputMode="tel"
                value={phone}
                maxLength={30}
                autoComplete="off"
                onChange={(e) => setPhone(e.target.value.replace(/[^+0-9 ().-]/g, ''))}
                className="h-7 text-body-lg"
              />
            </label>
            <label className="flex min-h-7 items-center gap-1.5 text-body-lg">
              <input
                type="checkbox"
                className="size-3 shrink-0 accent-primary"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
              />
              They agreed that we keep their name and phone number
            </label>
          </form>
        )}
        {error ? (
          <p role="alert" className="text-body-lg text-danger">
            {error}
          </p>
        ) : null}
        <ModalFooter>
          <Button variant="ghost" size="lg" onClick={known ? () => setKnown(null) : onBack}>
            Back
          </Button>
          {known ? (
            <Button size="lg" onClick={() => onAdded(known)}>
              Add {shortOf(known)} to the bill
            </Button>
          ) : (
            <Button size="lg" type="submit" form="new-customer" disabled={!ready || busy}>
              Add customer
            </Button>
          )}
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/** A guest pays cash towards what they owe: whose account, then how much. It goes into the open drawer. */
export function CreditPaymentDialog({
  locationId,
  shiftId,
  onPaid,
  onClose,
}: {
  locationId: string;
  shiftId: string;
  onPaid: (shift: Shift, text: string) => void;
  onClose: () => void;
}) {
  // One id for this payment: pressed twice, or again after a lost answer, the cash is taken once.
  const [id] = useState(() => newId());
  const [customer, setCustomer] = useState<PosCustomer | null>(null);
  const { me } = useContext(ShellContext);
  const [step, setStep] = useState<'who' | 'amount'>('who');
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const owed = customer?.credit?.owedMinor ?? 0;
  /** What a colleague owes is for managers: whoever takes the cash types what they are given, and the server checks it. */
  const hidden = customer?.credit?.staff?.shown === false;
  const own = customer !== null && isOwn(customer, me);
  const nothing = !hidden && owed <= 0;
  const amountMinor = parseMajor(amount) ?? 0;
  const save = async () => {
    if (!customer) return;
    setBusy(true);
    setError(null);
    try {
      const shift = await api.cashMovement(shiftId, {
        kind: 'in',
        amountMinor,
        reason: '',
        id,
        customerId: customer.id,
      });
      onPaid(shift, `${formatMinor(amountMinor)} taken from ${customer.name}`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not record the payment');
      setBusy(false);
    }
  };
  return (
    <Modal open onOpenChange={(o) => !o && !busy && onClose()}>
      <ModalContent
        title="Guest pays what they owe"
        description="Cash into this drawer. It pays the oldest bills first and is not a new sale."
        className="max-w-70 gap-1.5"
      >
        {step === 'who' || !customer ? (
          <div className="flex h-60 flex-col gap-1.5">
            <CustomerPicker
              locationId={locationId}
              credit
              selected={customer}
              onSelect={(c) => {
                setCustomer(c);
                setAmount('');
              }}
            />
          </div>
        ) : (
          <>
            <div className="flex items-end justify-between gap-2 rounded-lg bg-background px-2 py-1.5">
              <span className="min-w-0 text-body-lg">
                <span className="block truncate font-semibold">{customer.name}</span>
                <span className="text-muted-foreground">
                  {hidden ? 'Staff account' : `Owes ${formatMinor(owed)}`}
                </span>
              </span>
              <span className="text-amount-lg font-bold tabular-nums" aria-label="Cash taken">
                {formatMinor(amountMinor)}
              </span>
            </div>
            {customer.credit?.mayBeOld ? (
              <p className="rounded-lg bg-warning-soft px-2 py-1 text-body text-warning">
                This location is offline, so the balance may be old.
              </p>
            ) : null}
            {hidden ? null : (
              <Button variant="outline" size="lg" onClick={() => setAmount(toMajor(owed))}>
                All of it, {formatMinor(owed)}
              </Button>
            )}
            <AmountPad value={amount} onChange={setAmount} label="Cash taken keypad" />
            {!hidden && amountMinor > owed ? (
              <p className="text-body text-danger">That is more than they owe.</p>
            ) : null}
          </>
        )}
        {customer && step === 'who' && (own || nothing) ? (
          <p className="text-body-lg text-muted-foreground">
            {own
              ? 'This is your own account: somebody else has to take the cash.'
              : `${customer.name} owes nothing.`}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-body-lg text-danger">
            {error}
          </p>
        ) : null}
        <ModalFooter>
          <Button
            variant="ghost"
            size="lg"
            disabled={busy}
            onClick={step === 'amount' ? () => setStep('who') : onClose}
          >
            {step === 'amount' ? 'Back' : 'Cancel'}
          </Button>
          {step === 'who' ? (
            <Button
              size="lg"
              disabled={!customer || own || nothing}
              onClick={() => setStep('amount')}
            >
              Next
            </Button>
          ) : (
            <Button
              size="lg"
              disabled={busy || amountMinor <= 0 || (!hidden && amountMinor > owed)}
              onClick={() => void save()}
            >
              Take {formatMinor(amountMinor)}
            </Button>
          )}
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
