import type { CreditTransfer, NamedAccount } from '@tably/domain';
import { Button, cn, Modal, ModalClose, ModalContent, ModalFooter, ModalTrigger } from '@tably/ui';
import { useState } from 'react';
import { useFetcher } from 'react-router';
import { formatMoney, parseMajor, toMajor } from '../lib/money';
import { day } from '../lib/reports';
import { AccountName } from './account-name';
import { Field, FormError, TextField, useDialogState, type ActionResult } from './bits';
import { errorOf, RecordId } from './customers';
import { useClock } from './location-clock';
import { DialogButtons } from './money-bar';
import { selectClass } from './po-form';

/*
 * Moving a debt to somebody else (designs `credit-transfer-ask`, `credit-transfers`): one person asks, another who is
 * neither of the two agrees, and only the yes posts. What is owed in total stays the same.
 */

interface Party {
  id: string;
  name: string;
  owedMinor: number;
  limitMinor: number;
}

/** Lines of names and amounts, the last one the total. */
function Sums({ rows }: { rows: readonly (readonly [string, string])[] }) {
  return (
    <dl className="grid grid-cols-[1fr_auto] gap-x-2 gap-y-1 text-body tabular-nums">
      {rows.map(([label, value], i) => {
        const last = i === rows.length - 1 && 'border-t pt-1 font-medium';
        return (
          <div key={label} className="contents">
            <dt className={cn(last)}>{label}</dt>
            <dd className={cn('text-right', last)}>{value}</dd>
          </div>
        );
      })}
    </dl>
  );
}

export function MoveDebtDialog({
  from,
  others,
  dueOn,
  staff = false,
}: {
  from: Party;
  others: readonly Party[];
  /** Of the oldest bill with something left: what is moved stays due then. */
  dueOn: string | null;
  staff?: boolean;
}) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline">Move debt…</Button>
      </ModalTrigger>
      <ModalContent
        title="Ask to move a debt"
        description={`${from.name} owes ${formatMoney(from.owedMinor)}.`}
      >
        {open ? (
          <fetcher.Form method="post" className="grid gap-2">
            <input type="hidden" name="intent" value="move" />
            <input type="hidden" name="id" value={from.id} />
            <RecordId />
            <MoveFields from={from} others={others} staff={staff} />
            <p className="rounded-md bg-info-soft px-1.5 py-1 text-body text-info">
              <strong className="font-medium">Nothing changes yet.</strong> An owner who is neither
              of them has to agree.
              {dueOn ? ` What is moved stays due on ${day(dueOn)}.` : ''}
            </p>
            <FormError message={errorOf(fetcher.data)} />
            <DialogButtons busy={fetcher.state !== 'idle'} disabled={others.length === 0}>
              Ask
            </DialogButtons>
          </fetcher.Form>
        ) : null}
      </ModalContent>
    </Modal>
  );
}

function MoveFields({
  from,
  others,
  staff,
}: {
  from: Party;
  others: readonly Party[];
  staff: boolean;
}) {
  const [toId, setToId] = useState('');
  const [amount, setAmount] = useState(toMajor(from.owedMinor));
  const to = others.find((o) => o.id === toId);
  const minor = Math.max(0, parseMajor(amount) ?? 0);
  return (
    <>
      <Field
        label="To"
        htmlFor="move-to"
        hint={
          others.length
            ? undefined
            : `Nobody else ${staff ? 'on the staff ' : ''}has an account. Open one first.`
        }
      >
        <select
          id="move-to"
          name="toId"
          className={selectClass}
          value={toId}
          onChange={(e) => setToId(e.target.value)}
          required
        >
          <option value="">Choose…</option>
          {others.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name} · owes {formatMoney(o.owedMinor)} of {formatMoney(o.limitMinor)}
            </option>
          ))}
        </select>
      </Field>
      <TextField
        id="move-amount"
        name="amount"
        label="Amount"
        inputMode="decimal"
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
        required
      />
      <TextField id="move-reason" name="reason" label="Why" maxLength={200} required />
      {to && minor > 0 && minor <= from.owedMinor ? (
        <>
          <Sums
            rows={[
              [`${from.name} will owe`, formatMoney(from.owedMinor - minor)],
              [`${to.name} will owe`, formatMoney(to.owedMinor + minor)],
              ['Owed by both, as now', formatMoney(from.owedMinor + to.owedMinor)],
            ]}
          />
          <OverLimit to={to} amountMinor={minor} />
        </>
      ) : null}
      {minor > from.owedMinor ? (
        <p className="text-body-sm text-danger">
          That is more than the {formatMoney(from.owedMinor)} they owe.
        </p>
      ) : null}
    </>
  );
}

function OverLimit({ to, amountMinor }: { to: Omit<Party, 'id'>; amountMinor: number }) {
  const over = to.owedMinor + amountMinor - to.limitMinor;
  return over > 0 ? (
    <p className="rounded-md bg-warning-soft px-1.5 py-1 text-body-sm text-warning">
      {to.name} will be {formatMoney(over)} over their {formatMoney(to.limitMinor)} limit.
    </p>
  ) : null;
}

/** On the page of either: who asked, and Take it back for them. */
export function WaitingTransfer({ transfer: t }: { transfer: CreditTransfer }) {
  const fetcher = useFetcher<ActionResult>();
  const clock = useClock();
  return (
    <div
      role="status"
      aria-label="Transfer waiting"
      className="flex flex-wrap items-center gap-2 rounded-md bg-warning-soft px-2 py-1.5"
    >
      <p className="min-w-0 flex-1 text-body text-warning">
        {t.mine ? 'You' : t.askedByName} asked to move {formatMoney(t.amountMinor)} from{' '}
        {t.from.name} to {t.to.name} on {day(clock.isoDay(t.askedAt))}: “{t.reason}”. Somebody else
        has to agree.
      </p>
      {t.mine ? (
        <fetcher.Form method="post">
          <input type="hidden" name="intent" value="withdraw-transfer" />
          <input type="hidden" name="id" value={t.id} />
          <Button type="submit" variant="outline" size="sm" disabled={fetcher.state !== 'idle'}>
            Take it back
          </Button>
        </fetcher.Form>
      ) : null}
      <FormError message={errorOf(fetcher.data)} />
    </div>
  );
}

export function TurnDownTransfer({ transfer: t }: { transfer: CreditTransfer }) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline" size="sm">
          Turn down…
        </Button>
      </ModalTrigger>
      <ModalContent
        title={`Turn down moving ${formatMoney(t.amountMinor)}?`}
        description={`${t.askedByName} asked to move it from ${t.from.name} to ${t.to.name}: “${t.reason}”. Nothing is posted, and ${t.from.name} still owes it.`}
      >
        {open ? (
          <fetcher.Form method="post" className="grid gap-2">
            <input type="hidden" name="intent" value="reject-transfer" />
            <input type="hidden" name="id" value={t.id} />
            <TextField id="turn-down-transfer" name="reason" label="Why" maxLength={200} required />
            <FormError message={errorOf(fetcher.data)} />
            <DialogButtons busy={fetcher.state !== 'idle'}>Turn down</DialogButtons>
          </fetcher.Form>
        ) : null}
      </ModalContent>
    </Modal>
  );
}

/** Say yes: what each owes after it, and what posts. */
export function AgreeTransfer({
  transfer: t,
  account,
}: {
  transfer: CreditTransfer;
  /** 1050, or 1060 between staff. */
  account: NamedAccount | undefined;
}) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useState(false);
  const clock = useClock();
  const tooMuch = t.amountMinor > t.from.owedMinor;
  const amount = formatMoney(t.amountMinor);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button size="sm">Agree…</Button>
      </ModalTrigger>
      <ModalContent
        title={`Move ${amount} from ${t.from.name} to ${t.to.name}?`}
        description={`${t.askedByName} asked on ${day(clock.isoDay(t.askedAt))}: “${t.reason}”.`}
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="approve-transfer" />
          <input type="hidden" name="id" value={t.id} />
          {tooMuch ? (
            <p role="alert" className="rounded-md bg-danger-soft px-1.5 py-1 text-body text-danger">
              {t.from.name} owes {formatMoney(t.from.owedMinor)} now, less than this, so it cannot
              be moved. Turn it down, and ask again for what is left.
            </p>
          ) : (
            <>
              <Sums
                rows={[
                  [`${t.from.name} will owe`, formatMoney(t.from.owedMinor - t.amountMinor)],
                  [`${t.to.name} will owe`, formatMoney(t.to.owedMinor + t.amountMinor)],
                  ['Owed by both, as now', formatMoney(t.from.owedMinor + t.to.owedMinor)],
                ]}
              />
              <OverLimit to={t.to} amountMinor={t.amountMinor} />
              <p className="rounded-md bg-info-soft px-1.5 py-1 text-body">
                Posts today: {amount} off and {amount} on{' '}
                {account ? <AccountName account={account} /> : 'the same account'}, so its balance
                stays. It can be undone.
              </p>
            </>
          )}
          <FormError message={errorOf(fetcher.data)} />
          <ModalFooter>
            <ModalClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={tooMuch || fetcher.state !== 'idle'}>
              Move {amount}
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}
