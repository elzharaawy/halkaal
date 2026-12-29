import {
  canOpenPage,
  CREDIT_PAYMENT_LABEL,
  CREDIT_PAYMENT_METHODS,
  CREDIT_PAYOUT_LABEL,
  CREDIT_PAYOUT_METHODS,
  daysLate,
  hqPage,
  newId,
  planCreditPayment,
  type CreditPaymentMethod,
  type CreditPayoutMethod,
  type CreditSummary,
  type CustomerDetail,
} from '@tably/domain';
import {
  Button,
  cn,
  Modal,
  ModalClose,
  ModalContent,
  ModalFooter,
  ModalTrigger,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TabNav,
  tabNavItemActiveClass,
  tabNavItemClass,
} from '@tably/ui';
import { Plus } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink, useFetcher } from 'react-router';
import { formatMoney, parseMajor, toMajor } from '../lib/money';
import { day } from '../lib/reports';
import { Field, FormError, TextField, useDialogState, useViewer, type ActionResult } from './bits';
import { DialogButtons } from './money-bar';
import { selectClass } from './po-form';
import { useQueryLink } from './sales-report-bar';

export function CustomerTabs() {
  const viewer = useViewer();
  return (
    <TabNav label="Customer sections">
      {[
        { page: 'customers' as const, end: true },
        { page: 'customer-segments' as const },
        { page: 'guest-credit' as const, end: true },
        { page: 'quotations' as const },
        { page: 'invoices' as const },
      ]
        .filter((t) => canOpenPage(hqPage(t.page), viewer))
        .map((t) => ({ to: hqPage(t.page).path, label: hqPage(t.page).label, end: t.end ?? false }))
        .map((t) => (
          <NavLink
            key={t.to}
            to={t.to}
            end={t.end}
            className={({ isActive }) => cn(tabNavItemClass, isActive && tabNavItemActiveClass)}
          >
            {t.label}
          </NavLink>
        ))}
    </TabNav>
  );
}

/** Cash is of today. Else what was typed, but no later than today at the place: its day may start later than another's. */
const dateAt = (place: { today: string } | undefined, cash: boolean, typed: string) =>
  place && (cash || typed > place.today) ? place.today : typed;

/** One choice of a list's `filter`; the search stays. */
export function FilterChips<T extends string>({
  label,
  value,
  first,
  options,
}: {
  label: string;
  value: T;
  /** The filter an address without one shows. */
  first: T;
  options: readonly { value: T; label: string }[];
}) {
  const link = useQueryLink();
  return (
    <nav aria-label={label} className="flex flex-wrap gap-1">
      {options.map((o) => (
        <Link
          key={o.value}
          to={link({ filter: o.value === first ? null : o.value })}
          aria-current={o.value === value ? 'true' : undefined}
          className={cn(
            'flex h-4.5 items-center rounded-full border px-2 text-body transition-colors',
            o.value === value
              ? 'border-primary bg-primary-soft text-primary'
              : 'bg-surface hover:bg-muted',
          )}
        >
          {o.label}
        </Link>
      ))}
    </nav>
  );
}

export function CreditPill({ credit, today }: { credit: CreditSummary; today: string }) {
  if (credit.hold) return <StatusPill tone="danger">On hold</StatusPill>;
  if (credit.overLimit) return <StatusPill tone="danger">Over the limit</StatusPill>;
  if (credit.oldestDueOn && daysLate(credit.oldestDueOn, today) > 0)
    return <StatusPill tone="warning">Late</StatusPill>;
  return <StatusPill tone="success">Open</StatusPill>;
}

export const errorOf = (r: ActionResult | undefined) => (r && !r.ok ? r.error : null);

function Tick({
  name,
  label,
  hint,
  ...props
}: {
  name: string;
  label: string;
  hint?: string;
  defaultChecked?: boolean;
  required?: boolean;
}) {
  return (
    <label className="flex items-start gap-1 text-body">
      <input type="checkbox" name={name} className="mt-0.25 size-2 accent-primary" {...props} />
      <span>
        {label}
        {hint ? <span className="block text-body-sm text-muted-foreground">{hint}</span> : null}
      </span>
    </label>
  );
}

type Editable = Pick<
  CustomerDetail,
  | 'id'
  | 'name'
  | 'isCompany'
  | 'phone'
  | 'email'
  | 'note'
  | 'offersOkOn'
  | 'billingAddress'
  | 'taxNumber'
  | 'exempt'
>;

/** Add a customer, or change one's details. */
export function CustomerForm({
  businessId,
  customer,
}: {
  businessId: string;
  customer?: Editable;
}) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        {customer ? (
          <Button variant="outline">Edit</Button>
        ) : (
          <Button>
            <Plus aria-hidden /> Add customer
          </Button>
        )}
      </ModalTrigger>
      <ModalContent
        title={customer ? `Edit ${customer.name}` : 'Add customer'}
        description={
          customer ? undefined : 'Only what you need to know them by. A name is enough to start.'
        }
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value={customer ? 'edit' : 'add'} />
          <input type="hidden" name="id" value={customer?.id ?? businessId} />
          <TextField
            id="customer-name"
            name="name"
            label="Name"
            defaultValue={customer?.name}
            maxLength={80}
            autoComplete="off"
            required
          />
          <Tick
            name="isCompany"
            label="This is a company"
            defaultChecked={customer?.isCompany ?? false}
          />
          <div className="grid gap-2 sm:grid-cols-2">
            <TextField
              id="customer-phone"
              name="phone"
              type="tel"
              label="Phone (optional)"
              defaultValue={customer?.phone ?? ''}
              maxLength={30}
              autoComplete="off"
            />
            <TextField
              id="customer-email"
              name="email"
              type="email"
              label="E-mail (optional)"
              defaultValue={customer?.email ?? ''}
              maxLength={200}
              autoComplete="off"
            />
          </div>
          <TextField
            id="customer-note"
            name="note"
            label="Note (optional)"
            hint="Do not write health details here."
            defaultValue={customer?.note ?? ''}
            maxLength={500}
            autoComplete="off"
          />
          <details
            className="rounded-md border px-1.5 py-1"
            open={!!(customer?.billingAddress ?? customer?.taxNumber ?? customer?.exempt)}
          >
            <summary className="cursor-pointer text-body font-medium">For invoices</summary>
            <div className="grid gap-2 pb-0.5 pt-1.5">
              <Field label="Billing address" htmlFor="customer-address">
                <textarea
                  id="customer-address"
                  name="billingAddress"
                  rows={3}
                  maxLength={300}
                  defaultValue={customer?.billingAddress ?? ''}
                  className="w-full rounded-md border bg-surface px-1.5 py-1 text-body focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                />
              </Field>
              <TextField
                id="customer-tax-number"
                name="taxNumber"
                label="Their tax number"
                defaultValue={customer?.taxNumber ?? ''}
                maxLength={40}
                autoComplete="off"
              />
              <fieldset className="grid gap-1">
                <legend className="pb-0.5 text-body font-medium">Pays no sales tax</legend>
                <p className="text-body-sm text-muted-foreground">
                  Only with their exemption certificate. Both are printed on the invoice. Bills at
                  the till are always taxed.
                </p>
                <div className="grid gap-2 sm:grid-cols-2">
                  <TextField
                    id="customer-exempt-reason"
                    name="exemptReason"
                    label="Reason"
                    placeholder="School, reseller…"
                    defaultValue={customer?.exempt?.reason ?? ''}
                    maxLength={100}
                    autoComplete="off"
                  />
                  <TextField
                    id="customer-exempt-certificate"
                    name="exemptCertificate"
                    label="Certificate number"
                    defaultValue={customer?.exempt?.certificate ?? ''}
                    maxLength={60}
                    autoComplete="off"
                  />
                </div>
              </fieldset>
            </div>
          </details>
          <Tick
            name="offersOk"
            label="They want offers by e-mail"
            hint="Only if they said so. The day they did is kept."
            defaultChecked={!!customer?.offersOkOn}
          />
          {customer ? null : (
            <Tick
              name="consent"
              label="They agreed that you keep these details"
              hint="You can delete them again whenever they ask, once nothing is owed."
              required
            />
          )}
          <FormError message={errorOf(fetcher.data)} />
          <DialogButtons busy={fetcher.state !== 'idle'}>
            {customer ? 'Save' : 'Add customer'}
          </DialogButtons>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

const DUE_HINT = 'Days after the bill. Bills already on the account keep their day.';

/** Open an account, or change its limit. With `people`, the customer is chosen here. */
export function AccountDialog({
  customer,
  people,
  start,
  trigger,
}: {
  customer?: { id: string; name: string };
  people?: readonly { id: string; name: string }[];
  start: { limitMinor: number; dueDays: number };
  trigger: { label: ReactNode; variant?: 'primary' | 'outline'; opens: boolean };
}) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant={trigger.variant ?? 'outline'}>{trigger.label}</Button>
      </ModalTrigger>
      <ModalContent
        title={
          trigger.opens
            ? customer
              ? `Open an account for ${customer.name}`
              : 'Open an account'
            : `Limit of ${customer?.name ?? ''}`
        }
        description="Staff can put bills on it up to the limit. Over it, a manager's PIN is needed. It works at all your locations."
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="account" />
          {customer ? <input type="hidden" name="id" value={customer.id} /> : null}
          {people ? (
            <Field
              label="Customer"
              htmlFor="account-customer"
              hint={
                people.length
                  ? 'Somebody new? Add them under Customers first.'
                  : 'Everybody has an account already. Add somebody under Customers first.'
              }
            >
              <select id="account-customer" name="id" className={selectClass} required>
                <option value="">Choose…</option>
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
          <div className="grid gap-2 sm:grid-cols-2">
            <TextField
              id="account-limit"
              name="limit"
              label="Limit in $"
              inputMode="decimal"
              defaultValue={toMajor(start.limitMinor)}
              required
            />
            <TextField
              id="account-days"
              name="dueDays"
              label="Pays within (days)"
              inputMode="numeric"
              hint={trigger.opens ? undefined : DUE_HINT}
              defaultValue={String(start.dueDays)}
              required
            />
          </div>
          <FormError message={errorOf(fetcher.data)} />
          <DialogButtons busy={fetcher.state !== 'idle'}>
            {trigger.opens ? 'Open the account' : 'Save'}
          </DialogButtons>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

/** Put on hold (with a reason), or take off again. */
export function HoldButton({ id, name, held }: { id: string; name: string; held: boolean }) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  if (held)
    return (
      <fetcher.Form method="post">
        <input type="hidden" name="intent" value="release" />
        <input type="hidden" name="id" value={id} />
        <Button type="submit" variant="outline" disabled={fetcher.state !== 'idle'}>
          Take off hold
        </Button>
        <FormError message={errorOf(fetcher.data)} />
      </fetcher.Form>
    );
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline">Put on hold</Button>
      </ModalTrigger>
      <ModalContent
        title={`Put ${name} on hold`}
        description="New bills then need a manager's PIN, at every location. What they owe stays as it is."
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="hold" />
          <input type="hidden" name="id" value={id} />
          <TextField id="hold-reason" name="reason" label="Reason" maxLength={200} required />
          <FormError message={errorOf(fetcher.data)} />
          <DialogButtons busy={fetcher.state !== 'idle'}>Put on hold</DialogButtons>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

/** Design `guest-credit-payment`: what a payment pays, bill by bill, before it is recorded. */
export function PaymentDialog({
  customer: c,
  locationId,
  onClose,
}: {
  customer: CustomerDetail;
  /** The selected location, to start with. */
  locationId: string | null;
  onClose: () => void;
}) {
  const fetcher = useFetcher<ActionResult>();
  // One id per opened form: sent twice, it is still one payment.
  const [recordId] = useState(() => newId());
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<CreditPaymentMethod>('bank');
  const [placeId, setPlaceId] = useState(
    c.locations.find((l) => l.id === locationId)?.id ?? c.locations[0]?.id ?? '',
  );
  const place = c.locations.find((l) => l.id === placeId);
  const [paidOn, setPaidOn] = useState(place?.today ?? c.today);
  const done = fetcher.state === 'idle' && fetcher.data?.ok === true;
  useEffect(() => {
    if (done) onClose();
  }, [done, onClose]);
  const minor = Math.max(0, parseMajor(amount) ?? 0);
  const owed = c.credit?.owedMinor ?? 0;
  const plan = planCreditPayment(c.account?.bills ?? [], minor);
  const cash = method === 'cash';
  return (
    <Modal open onOpenChange={(o) => !o && onClose()}>
      <ModalContent
        title={`Record payment: ${c.name}`}
        description={`Owes ${formatMoney(owed)}`}
        className="max-w-80"
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="pay" />
          <input type="hidden" name="id" value={c.id} />
          <input type="hidden" name="recordId" value={recordId} />
          <div className="grid gap-2 sm:grid-cols-2">
            <TextField
              id="pay-amount"
              name="amount"
              label="Amount"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              autoFocus
              required
            />
            <TextField
              id="pay-date"
              name="paidOn"
              type="date"
              label="Date"
              // Cash goes into the drawer today; the field shows it.
              value={dateAt(place, cash, paidOn)}
              readOnly={cash}
              max={place?.today}
              onChange={(e) => setPaidOn(e.target.value)}
              required
            />
            <Field
              label="Paid by"
              htmlFor="pay-method"
              hint={
                place?.drawerOpen
                  ? undefined
                  : 'No drawer open in HQ there: take cash at another location, or bank it first.'
              }
            >
              <select
                id="pay-method"
                name="method"
                className={selectClass}
                value={method}
                onChange={(e) => setMethod(e.target.value as CreditPaymentMethod)}
              >
                {CREDIT_PAYMENT_METHODS.map((m) => (
                  <option key={m} value={m} disabled={m === 'cash' && !place?.drawerOpen}>
                    {CREDIT_PAYMENT_LABEL[m]}
                  </option>
                ))}
              </select>
            </Field>
            <TextField
              id="pay-reference"
              name="reference"
              label="Reference (optional)"
              hint="Never a card number"
              maxLength={40}
              autoComplete="off"
            />
          </div>
          {c.locations.length > 1 ? (
            <Field label="Taken at" htmlFor="pay-location">
              <select
                id="pay-location"
                name="locationId"
                className={selectClass}
                value={placeId}
                onChange={(e) => {
                  setPlaceId(e.target.value);
                  setMethod((m) => (m === 'cash' ? 'bank' : m));
                }}
              >
                {c.locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <input type="hidden" name="locationId" value={placeId} />
          )}
          <div className="grid gap-0.5">
            <h3 className="text-body font-medium">Pays the oldest bills first</h3>
            <div className="max-h-28 overflow-auto rounded-lg border">
              <Table aria-label="What this payment pays">
                <TableHeader>
                  <TableRow>
                    <TableHead>Bill</TableHead>
                    <TableHead>Due</TableHead>
                    <TableHead className="text-right">Owed</TableHead>
                    <TableHead className="text-right">This payment</TableHead>
                    <TableHead className="text-right">Left</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {plan.map((b) => (
                    <TableRow key={b.orderId ?? b.invoice?.id} className="tabular-nums [&>td]:py-1">
                      <TableCell>
                        {b.invoice?.number ?? `#${b.orderNumber}`}, {day(b.day)}
                      </TableCell>
                      <TableCell className={b.daysLate > 0 ? 'text-danger' : undefined}>
                        {day(b.dueOn)}
                      </TableCell>
                      <TableCell className="text-right">{formatMoney(b.leftMinor)}</TableCell>
                      <TableCell className="text-right">{formatMoney(b.paysMinor)}</TableCell>
                      <TableCell className="text-right">
                        {formatMoney(b.leftMinor - b.paysMinor)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
          <p className="flex justify-between font-semibold tabular-nums">
            {minor > owed ? 'More than is owed' : 'Still owed after this'}
            <span className={minor > owed ? 'text-danger' : undefined}>
              {formatMoney(Math.abs(owed - minor))}
            </span>
          </p>
          <p className="text-body-sm text-muted-foreground">
            No new sale and no new tax: both were counted when the bills were closed. A mistake is
            undone, never edited.
          </p>
          <FormError message={errorOf(fetcher.data)} />
          <ModalFooter>
            <ModalClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </ModalClose>
            <Button
              type="submit"
              disabled={fetcher.state !== 'idle' || minor <= 0 || minor > owed || done}
            >
              Record {minor > 0 ? formatMoney(minor) : 'payment'}
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

/** Owners only: give a guest in credit their money back. */
export function PayBackDialog({
  customer: c,
  locationId,
}: {
  customer: CustomerDetail;
  /** The selected location, to start with. */
  locationId: string | null;
}) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const inCredit = -(c.credit?.owedMinor ?? 0);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline">Pay back credit</Button>
      </ModalTrigger>
      <ModalContent
        title={`Pay ${c.name} back`}
        description={`${formatMoney(inCredit)} in credit: they paid more than they owe.`}
      >
        {open ? (
          <fetcher.Form method="post" className="grid gap-2">
            <input type="hidden" name="intent" value="pay-back" />
            <input type="hidden" name="id" value={c.id} />
            <RecordId />
            {c.notInSync.length > 0 ? (
              <p className="rounded-md bg-warning-soft px-1.5 py-1 text-body-sm text-warning">
                Not in sync now: {c.notInSync.join(', ')}. A bill from there may still use this
                credit.
              </p>
            ) : null}
            <PayBackFields customer={c} locationId={locationId} inCredit={inCredit} />
            <p className="text-body-sm text-muted-foreground">
              Tably only records it: send the transfer at your bank, or hand over the cash. No sale
              and no tax change.
            </p>
            <FormError message={errorOf(fetcher.data)} />
            <DialogButtons busy={fetcher.state !== 'idle'}>Record pay back</DialogButtons>
          </fetcher.Form>
        ) : null}
      </ModalContent>
    </Modal>
  );
}

function PayBackFields({
  customer: c,
  locationId,
  inCredit,
}: {
  customer: CustomerDetail;
  locationId: string | null;
  inCredit: number;
}) {
  const [method, setMethod] = useState<CreditPayoutMethod>('bank');
  const [placeId, setPlaceId] = useState(
    c.locations.find((l) => l.id === locationId)?.id ?? c.locations[0]?.id ?? '',
  );
  const place = c.locations.find((l) => l.id === placeId);
  const [paidOn, setPaidOn] = useState(place?.today ?? c.today);
  const cash = method === 'cash';
  return (
    <>
      <div className="grid gap-2 sm:grid-cols-2">
        <TextField
          id="pay-back-amount"
          name="amount"
          label="Amount"
          inputMode="decimal"
          hint={`At most ${formatMoney(inCredit)}`}
          defaultValue={toMajor(inCredit)}
          required
        />
        <TextField
          id="pay-back-date"
          name="paidOn"
          type="date"
          label="Date"
          value={dateAt(place, cash, paidOn)}
          readOnly={cash}
          max={place?.today}
          onChange={(e) => setPaidOn(e.target.value)}
          required
        />
        <Field
          label="Paid by"
          htmlFor="pay-back-method"
          hint={place?.drawerOpen ? undefined : 'No drawer is open in HQ there.'}
        >
          <select
            id="pay-back-method"
            name="method"
            className={selectClass}
            value={method}
            onChange={(e) => setMethod(e.target.value as CreditPayoutMethod)}
          >
            {CREDIT_PAYOUT_METHODS.map((m) => (
              <option key={m} value={m} disabled={m === 'cash' && !place?.drawerOpen}>
                {CREDIT_PAYOUT_LABEL[m]}
              </option>
            ))}
          </select>
        </Field>
        <TextField
          id="pay-back-reference"
          name="reference"
          label="Reference (optional)"
          hint="Never a card number"
          maxLength={40}
          autoComplete="off"
        />
      </div>
      {c.locations.length > 1 ? (
        <Field label="Location" htmlFor="pay-back-location">
          <select
            id="pay-back-location"
            name="locationId"
            className={selectClass}
            value={placeId}
            onChange={(e) => {
              setPlaceId(e.target.value);
              setMethod('bank');
            }}
          >
            {c.locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </Field>
      ) : (
        <input type="hidden" name="locationId" value={placeId} />
      )}
    </>
  );
}

/** One id per opened form: sent twice, it is still one record. */
export function RecordId() {
  const [id] = useState(() => newId());
  return <input type="hidden" name="recordId" value={id} />;
}

/** Remove the name and contact details, when the customer asks. */
export function DeleteCustomer({
  id,
  name,
  owedMinor,
}: {
  id: string;
  name: string;
  owedMinor: number;
}) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="ghost" size="sm" disabled={owedMinor !== 0}>
          Delete customer
        </Button>
      </ModalTrigger>
      <ModalContent
        title={`Delete ${name}?`}
        description="Their name, phone, e-mail, address and note are removed for good. Bills and amounts stay in the books under “Deleted customer”. Invoices already issued keep the name and address printed on them."
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="delete" />
          <input type="hidden" name="id" value={id} />
          <FormError message={errorOf(fetcher.data)} />
          <DialogButtons busy={fetcher.state !== 'idle'}>Delete</DialogButtons>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}
