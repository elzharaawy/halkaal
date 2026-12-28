import type { NamedAccount, WriteOffRequest } from '@tably/domain';
import { Button, Modal, ModalClose, ModalContent, ModalFooter, ModalTrigger } from '@tably/ui';
import { useState } from 'react';
import { useFetcher } from 'react-router';
import { formatMoney, toMajor } from '../lib/money';
import { day } from '../lib/reports';
import { AccountName } from './account-name';
import { FormError, TextField, useDialogState, type ActionResult } from './bits';
import { errorOf, RecordId } from './customers';
import { useClock } from './location-clock';
import { DialogButtons } from './money-bar';

/*
 * Giving up a debt (designs `write-off-ask`, `-own`, `-waiting`, `-decide`): one person asks, another agrees, and only the
 * yes posts. The API decides who may; these say it first.
 */

/** Ask for a write-off, or, for the one person who may write off debts, do it at once. */
export function WriteOffDialog({
  id,
  name,
  owedMinor,
  alone,
}: {
  id: string;
  name: string;
  owedMinor: number;
  /** Nobody else can agree. */
  alone: boolean;
}) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline">Write off…</Button>
      </ModalTrigger>
      <ModalContent
        title={alone ? 'Write off a debt' : 'Ask to write off a debt'}
        description={`${name} owes ${formatMoney(owedMinor)}. For money you will not get: the sale and its tax stay as they were.`}
      >
        {open ? (
          <fetcher.Form method="post" className="grid gap-2">
            <input type="hidden" name="intent" value="write-off" />
            <input type="hidden" name="id" value={id} />
            <input type="hidden" name="own" value={alone ? '1' : ''} />
            <RecordId />
            <TextField
              id="write-off-amount"
              name="amount"
              label="Amount"
              inputMode="decimal"
              hint="The oldest bills go first."
              defaultValue={toMajor(owedMinor)}
              required
            />
            <TextField id="write-off-reason" name="reason" label="Why" maxLength={200} required />
            {alone ? (
              <p className="rounded-md bg-warning-soft px-1.5 py-1 text-body text-warning">
                <strong className="font-medium">Nobody else can agree to this.</strong> You are the
                only one who may write off debts, so it posts at once. The register marks it “Own
                approval”.
              </p>
            ) : (
              <p className="rounded-md bg-info-soft px-1.5 py-1 text-body text-info">
                <strong className="font-medium">Nothing changes yet.</strong> Somebody else who may
                write off debts has to agree.
              </p>
            )}
            <p className="text-body-sm text-muted-foreground">
              Some states give back sales tax on a debt that is never paid. Ask your accountant.
            </p>
            <FormError message={errorOf(fetcher.data)} />
            <DialogButtons busy={fetcher.state !== 'idle'}>
              {alone ? 'Write off' : 'Ask'}
            </DialogButtons>
          </fetcher.Form>
        ) : null}
      </ModalContent>
    </Modal>
  );
}

/** On the customer's page: who asked, and Take it back for them. */
export function WaitingWriteOff({ request: r }: { request: WriteOffRequest }) {
  const fetcher = useFetcher<ActionResult>();
  const clock = useClock();
  return (
    <div
      role="status"
      aria-label="Write-off waiting"
      className="flex flex-wrap items-center gap-2 rounded-md bg-warning-soft px-2 py-1.5"
    >
      <p className="min-w-0 flex-1 text-body text-warning">
        {r.mine ? 'You' : r.askedByName} asked to write off {formatMoney(r.amountMinor)} on{' '}
        {day(clock.isoDay(r.askedAt))}: “{r.reason}”. Somebody else has to agree.
      </p>
      {r.mine ? (
        <fetcher.Form method="post">
          <input type="hidden" name="intent" value="withdraw-write-off" />
          <input type="hidden" name="id" value={r.id} />
          <Button type="submit" variant="outline" size="sm" disabled={fetcher.state !== 'idle'}>
            Take it back
          </Button>
        </fetcher.Form>
      ) : null}
      <FormError message={errorOf(fetcher.data)} />
    </div>
  );
}

/** Say no, with a reason. */
export function TurnDownDialog({ request: r }: { request: WriteOffRequest }) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline" size="sm">
          Turn down
        </Button>
      </ModalTrigger>
      <ModalContent
        title={`Turn down ${formatMoney(r.amountMinor)} for ${r.customerName}?`}
        description={`${r.askedByName} asked: “${r.reason}”. Nothing is posted, and they still owe it.`}
      >
        {open ? (
          <fetcher.Form method="post" className="grid gap-2">
            <input type="hidden" name="intent" value="reject-write-off" />
            <input type="hidden" name="id" value={r.id} />
            <TextField id="turn-down-reason" name="reason" label="Why" maxLength={200} required />
            <FormError message={errorOf(fetcher.data)} />
            <DialogButtons busy={fetcher.state !== 'idle'}>Turn down</DialogButtons>
          </fetcher.Form>
        ) : null}
      </ModalContent>
    </Modal>
  );
}

/** Say yes: what they owe now, and what posts. */
export function AgreeDialog({
  request: r,
  account,
  owedOn,
  alone,
}: {
  request: WriteOffRequest;
  account: NamedAccount | null;
  owedOn: NamedAccount | null;
  alone: boolean;
}) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useState(false);
  const clock = useClock();
  const tooMuch = r.amountMinor > r.owedNowMinor;
  const amount = formatMoney(r.amountMinor);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button size="sm">Agree…</Button>
      </ModalTrigger>
      <ModalContent
        title={`Write off ${amount} for ${r.customerName}?`}
        description={`${r.mine ? 'You' : r.askedByName} asked on ${day(clock.isoDay(r.askedAt))}: “${r.reason}”.`}
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="approve-write-off" />
          <input type="hidden" name="id" value={r.id} />
          <dl className="grid grid-cols-[1fr_auto] gap-x-2 gap-y-1 text-body tabular-nums">
            <dt>Owes now</dt>
            <dd className="text-right">{formatMoney(r.owedNowMinor)}</dd>
            <dt>Written off</dt>
            <dd className="text-right">−{amount}</dd>
            {tooMuch ? null : (
              <>
                <dt className="font-medium">Still owes</dt>
                <dd className="text-right font-medium">
                  {formatMoney(r.owedNowMinor - r.amountMinor)}
                </dd>
              </>
            )}
          </dl>
          {tooMuch ? (
            <p role="alert" className="rounded-md bg-danger-soft px-1.5 py-1 text-body text-danger">
              They owe less than this now, so it cannot be written off. Turn it down, and ask again
              for what is left.
            </p>
          ) : (
            <p className="rounded-md bg-info-soft px-1.5 py-1 text-body">
              Posts today: {account ? <AccountName account={account} /> : 'account 6600'} {amount},
              against {owedOn ? <AccountName account={owedOn} /> : 'account 1050'}. It can be
              undone.
              {r.mine && alone ? ' The register marks it “Own approval”.' : ''}
            </p>
          )}
          <FormError message={errorOf(fetcher.data)} />
          <ModalFooter>
            <ModalClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={tooMuch || fetcher.state !== 'idle'}>
              Write off {amount}
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}
