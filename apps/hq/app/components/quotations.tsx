import {
  addDays,
  MAX_QUOTATION_DAYS,
  QUOTATION_DAYS,
  type Quotation,
  type QuotationVersion,
} from '@tably/domain';
import { Button, Modal, ModalContent, ModalTrigger } from '@tably/ui';
import { useEffect, useState } from 'react';
import { useFetcher } from 'react-router';
import { formatMoney } from '../lib/money';
import { FormError, TextField, useDialogState, useRecordId, type ActionResult } from './bits';
import { errorOf } from './customers';
import { DialogButtons } from './money-bar';

/** Design `quotation-send`: the last look before the customer can see it. */
export function SendQuotationDialog({
  quotation: q,
  version,
  onClose,
}: {
  quotation: Quotation;
  version: QuotationVersion;
  onClose: () => void;
}) {
  const fetcher = useFetcher<ActionResult>();
  const recordId = useRecordId(fetcher.data);
  const [lastDay, setLastDay] = useState(addDays(q.today, QUOTATION_DAYS));
  const done = fetcher.state === 'idle' && fetcher.data?.ok === true;
  useEffect(() => {
    if (done) onClose();
  }, [done, onClose]);
  const number = q.number ?? q.nextNumber;
  return (
    <Modal open onOpenChange={(o) => !o && onClose()}>
      <ModalContent
        title={q.number ? 'Send the change?' : 'Send this quotation?'}
        description={`${q.customer.name} · ${formatMoney(version.totalMinor)} · ${
          q.number
            ? `version ${version.no} of ${q.number}.`
            : `it gets the next number, ${q.nextNumber}.`
        }`}
        className="max-w-72"
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="send" />
          <input type="hidden" name="recordId" value={recordId} />
          <input type="hidden" name="revision" value={q.revision} />
          <input type="hidden" name="versionId" value={version.id} />
          <TextField
            id="quotation-last-day"
            name="lastDay"
            type="date"
            label="Prices hold until"
            hint="The last day to say yes."
            value={lastDay}
            min={q.today}
            max={addDays(q.today, MAX_QUOTATION_DAYS)}
            onChange={(e) => setLastDay(e.target.value)}
            required
          />
          {q.emailConfigured ? (
            <TextField
              id="quotation-to"
              name="to"
              type="email"
              label="E-mail to (optional)"
              hint="With the link and the PDF. Or leave it empty and copy the link yourself."
              defaultValue={q.customer.email ?? ''}
              maxLength={200}
              autoComplete="off"
            />
          ) : (
            <p className="rounded-md bg-info-soft px-1.5 py-1 text-body">
              E-mail is not set up here. After sending, copy the link and pass it on yourself.
            </p>
          )}
          <p className="rounded-md bg-warning-soft px-1.5 py-1 text-body">
            What was sent does not change. “Change” makes a new version with a new link. Whoever has
            the link can answer.
          </p>
          <FormError message={errorOf(fetcher.data)} />
          <DialogButtons busy={fetcher.state !== 'idle' || done}>Send {number}</DialogButtons>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

/** E-mail the link and the PDF again, or to somebody else. */
export function MailQuotationDialog({ quotation: q }: { quotation: Quotation }) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const recordId = useRecordId(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline">E-mail it…</Button>
      </ModalTrigger>
      <ModalContent
        title={`E-mail ${q.number}`}
        description="The link and the PDF go with a short text. Each e-mail is listed on this page."
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="mail" />
          <input type="hidden" name="recordId" value={recordId} />
          <TextField
            id="mail-to"
            name="to"
            type="email"
            label="To"
            defaultValue={q.customer.email ?? ''}
            maxLength={200}
            autoComplete="off"
            required
          />
          <FormError message={errorOf(fetcher.data)} />
          <DialogButtons busy={fetcher.state !== 'idle'}>Send</DialogButtons>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

/** The customer answered by phone or at the counter: who said it, and what. Kept with the name of who wrote it down. */
export function RecordAnswerDialog({
  quotation: q,
  version,
}: {
  quotation: Quotation;
  version: QuotationVersion;
}) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const [answer, setAnswer] = useState<'yes' | 'no'>('yes');
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline">They answered…</Button>
      </ModalTrigger>
      <ModalContent
        title={`What did ${q.customer.name} say?`}
        description={`${q.number}, version ${version.no}, ${formatMoney(version.totalMinor)}. By phone or in person: your name is kept with it.`}
        className="max-w-72"
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="answer" />
          <input type="hidden" name="versionId" value={version.id} />
          <input type="hidden" name="answer" value={answer} />
          <div role="group" aria-label="Answer" className="flex gap-1">
            {(['yes', 'no'] as const).map((a) => (
              <button
                key={a}
                type="button"
                aria-pressed={a === answer}
                onClick={() => setAnswer(a)}
                className="h-4.5 rounded-full border bg-surface px-2 text-body transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary aria-pressed:border-primary aria-pressed:bg-primary-soft aria-pressed:text-primary"
              >
                {a === 'yes' ? 'Yes' : 'No'}
              </button>
            ))}
          </div>
          <TextField id="answer-name" name="name" label="Who said it" maxLength={80} required />
          {answer === 'no' ? (
            <TextField
              id="answer-reason"
              name="reason"
              label="Why not (optional)"
              maxLength={300}
            />
          ) : (
            <p className="rounded-md bg-info-soft px-1.5 py-1 text-body">
              A yes makes a draft invoice. Nothing is in the books until somebody issues it.
            </p>
          )}
          <FormError message={errorOf(fetcher.data)} />
          <DialogButtons busy={fetcher.state !== 'idle'}>Save answer</DialogButtons>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

export function WithdrawQuotationDialog({ quotation: q }: { quotation: Quotation }) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="ghost">Withdraw…</Button>
      </ModalTrigger>
      <ModalContent
        title={`Withdraw ${q.number}?`}
        description="Its link stops working and nobody can say yes any more. It keeps its number and stays here."
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="withdraw" />
          <TextField id="withdraw-reason" name="reason" label="Why" maxLength={200} required />
          <FormError message={errorOf(fetcher.data)} />
          <DialogButtons busy={fetcher.state !== 'idle'}>Withdraw</DialogButtons>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

/** Copies the customer's link; it says so for a moment. */
export function CopyLink({ link }: { link: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2_000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      onClick={() => void navigator.clipboard.writeText(link).then(() => setCopied(true))}
    >
      {copied ? 'Copied' : 'Copy link'}
    </Button>
  );
}
