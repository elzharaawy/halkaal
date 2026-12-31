import { drawerChangedMessage, parseMajor, type HqClose, type LiveShifts } from '@tably/domain';
import { Button, Modal, ModalClose, ModalContent, ModalFooter } from '@tably/ui';
import { Lock } from 'lucide-react';
import { useState } from 'react';
import { useFetcher } from 'react-router';
import { formatMoney } from '../lib/money';
import { FormError, TextField, useDialogState, useRecordId, type ActionResult } from './bits';
import { DrawerDifference } from './drawer-difference';

type Venue = LiveShifts['venues'][number];
type OpenShift = NonNullable<Venue['shift']>;

const seenOf = (s: OpenShift): HqClose['seen'] => ({
  expectedMinor: s.expectedMinor ?? 0,
  countedMinor: s.countedAt ? s.countedMinor : null,
});

/**
 * Close a venue's drawer from HQ: the cash somebody counted, the difference, and why it is not done on the till. The form
 * sends what the person saw, so a drawer that took money meanwhile is not closed on old figures.
 */
export function CloseDrawerDialog({ venue: v, shift: s }: { venue: Venue; shift: OpenShift }) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const id = useRecordId(fetcher.data);
  const [seen, setSeen] = useState(() => seenOf(s));
  const [counted, setCounted] = useState('');
  const now = seenOf(s);
  const changed =
    now.expectedMinor !== seen.expectedMinor || now.countedMinor !== seen.countedMinor;
  const countedMinor = parseMajor(counted);
  const show = () => {
    setSeen(now);
    // Counted on the till already: that is the amount, unless somebody counted again.
    setCounted(now.countedMinor === null ? '' : (now.countedMinor / 100).toFixed(2));
    setOpen(true);
  };
  return (
    <>
      <Button size="sm" variant="outline" onClick={show}>
        <Lock aria-hidden /> Close drawer…
      </Button>
      <Modal open={open} onOpenChange={setOpen}>
        <ModalContent
          title={`Close the drawer at ${v.name}`}
          description={`${s.drawerName}, opened by ${s.openedByName}. Somebody at the venue counts the cash; you type it here.`}
        >
          <fetcher.Form method="post" className="grid gap-2">
            <input type="hidden" name="id" value={id} />
            <input type="hidden" name="shiftId" value={s.id} />
            <input type="hidden" name="expectedMinor" value={seen.expectedMinor} />
            <input type="hidden" name="seenCounted" value={seen.countedMinor ?? ''} />
            <dl className="grid gap-0.5 rounded-md bg-muted px-1.5 py-1 text-body-lg">
              <div className="flex justify-between gap-2">
                <dt>Should be in the drawer</dt>
                <dd className="tabular-nums">{formatMoney(seen.expectedMinor)}</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt>Difference</dt>
                <dd>
                  {countedMinor === null ? (
                    '–'
                  ) : (
                    <DrawerDifference minor={countedMinor - seen.expectedMinor} />
                  )}
                </dd>
              </div>
            </dl>
            <TextField
              id={`close-counted-${s.id}`}
              name="counted"
              label="Cash counted"
              hint={
                seen.countedMinor === null
                  ? 'All the cash in the drawer, the float included'
                  : `Counted on the till by ${s.countedByName ?? 'staff'}. Change it only if it was counted again.`
              }
              inputMode="decimal"
              value={counted}
              onChange={(e) => setCounted(e.target.value)}
              required
            />
            <TextField
              id={`close-reason-${s.id}`}
              name="reason"
              label="Reason"
              placeholder="Why it is closed from HQ"
              minLength={3}
              maxLength={200}
              required
            />
            {changed ? (
              <div role="alert" className="grid gap-1 rounded-md bg-warning-soft px-1.5 py-1">
                <p className="text-body">{drawerChangedMessage(seen, now)}</p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="justify-self-start"
                  onClick={() => setSeen(now)}
                >
                  Use the new figures
                </Button>
              </div>
            ) : null}
            <p className="text-body-sm text-muted-foreground">
              {v.link === 'cloud'
                ? 'It posts the same entries as closing it on the till, with your name.'
                : 'The Relay at the venue closes it, usually within half a minute, and it posts the same entries as closing it on the till, with your name.'}
            </p>
            <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
            <ModalFooter>
              <ModalClose asChild>
                <Button type="button" variant="outline">
                  Cancel
                </Button>
              </ModalClose>
              <Button type="submit" disabled={fetcher.state !== 'idle' || changed}>
                {fetcher.state !== 'idle' ? 'Closing…' : 'Close drawer'}
              </Button>
            </ModalFooter>
          </fetcher.Form>
        </ModalContent>
      </Modal>
    </>
  );
}

/** What became of the last closing asked for of a drawer that is still open. */
export function ClosingState({ closing: c }: { closing: Venue['closing'] }) {
  if (!c || c.status === 'done') return null;
  const asked = `${c.byName} asked to close it with ${formatMoney(c.countedMinor)}.`;
  if (c.status === 'waiting')
    return (
      <p role="status" className="rounded-md bg-info-soft px-1 py-0.5 text-body">
        {asked} Waiting for the Relay…
      </p>
    );
  return (
    <p role="alert" className="rounded-md bg-warning-soft px-1 py-0.5 text-body">
      {asked}{' '}
      {c.status === 'refused'
        ? `It was not closed: ${c.detail ?? 'the Relay refused it.'}`
        : c.handedOver
          ? 'The Relay has not said yet whether it is closed. Wait until it has synced before you try again.'
          : 'The Relay did not answer in time, so it was not closed. Try again, or close it on the till.'}
    </p>
  );
}
