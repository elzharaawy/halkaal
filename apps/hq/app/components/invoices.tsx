import {
  addDays,
  CREDIT_NOTE_REASONS,
  creditOf,
  type Invoice,
  type NamedAccount,
} from '@tably/domain';
import {
  Button,
  Input,
  Modal,
  ModalContent,
  ModalTrigger,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { useEffect, useState } from 'react';
import { Link, useFetcher } from 'react-router';
import { formatMoney } from '../lib/money';
import { readUnits, unitsText } from '../lib/purchasing';
import {
  FormError,
  TextField,
  useDialogState,
  usePermissions,
  useRecordId,
  type ActionResult,
} from './bits';
import { errorOf } from './customers';
import { DialogButtons } from './money-bar';

/** What issuing a typed invoice posts, one row per account; the parts taken from the lines, so they add up. */
function postings(i: Invoice): { name: string; minor: number }[] {
  const nameOf = (a: NamedAccount | null, code: string) => (a ? `${a.code} ${a.name}` : code);
  const revenue = new Map<string, number>();
  for (const l of i.lines)
    revenue.set(l.accountName, (revenue.get(l.accountName) ?? 0) + l.netMinor);
  return [
    { name: nameOf(i.owedOn, '1050'), minor: i.totalMinor },
    ...[...revenue].map(([name, net]) => ({ name, minor: 0 - net })),
    ...(i.taxMinor ? [{ name: nameOf(i.taxOn, '2100'), minor: 0 - i.taxMinor }] : []),
  ];
}

/** Design `invoice-issue`: the last look before it gets its number. */
export function IssueDialog({ invoice: i, onClose }: { invoice: Invoice; onClose: () => void }) {
  const fetcher = useFetcher<ActionResult>();
  const days = i.dueDays ?? i.account?.dueDays ?? 0;
  const [invoiceDay, setInvoiceDay] = useState(i.today);
  // Follows the invoice day until somebody types another.
  const [due, setDue] = useState<string | null>(null);
  const dueOn = due ?? (invoiceDay ? addDays(invoiceDay, days) : '');
  const done = fetcher.state === 'idle' && fetcher.data?.ok === true;
  useEffect(() => {
    if (done) onClose();
  }, [done, onClose]);
  const sale = i.kind === 'sale';
  const after = (i.account?.owedMinor ?? 0) + i.totalMinor;
  const refused = fetcher.data && !fetcher.data.ok ? fetcher.data.code : undefined;
  const over = sale && !!i.account && after > i.account.limitMinor;
  const askLimit = (sale && (over || !!i.account?.onHold)) || refused === 'OVER_LIMIT';
  return (
    <Modal open onOpenChange={(o) => !o && onClose()}>
      <ModalContent
        title="Issue this invoice?"
        description={`${i.customer.name} · ${formatMoney(i.totalMinor)} · it gets the next number, ${i.nextNumber}.`}
        className="max-w-72"
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="issue" />
          <input type="hidden" name="version" value={i.version} />
          <div className="grid items-start gap-2 sm:grid-cols-2">
            <TextField
              id="issue-day"
              name="day"
              type="date"
              label="Invoice day"
              hint={sale ? 'The day of the sale.' : undefined}
              value={invoiceDay}
              max={i.today}
              onChange={(e) => setInvoiceDay(e.target.value)}
              required
            />
            <TextField
              id="issue-due"
              name="dueOn"
              type="date"
              label="Due"
              value={dueOn}
              min={invoiceDay}
              onChange={(e) => setDue(e.target.value)}
              required
            />
          </div>
          {sale ? (
            <dl aria-label="Posts" className="grid gap-1 text-body tabular-nums">
              {postings(i).map((p) => (
                <div key={p.name} className="flex justify-between gap-2">
                  <dt className="text-muted-foreground">{p.name}</dt>
                  <dd>{formatMoney(p.minor)}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="rounded-md bg-info-soft px-1.5 py-1 text-body">
              <strong className="font-medium">Posts nothing.</strong> The till already put these
              sales in the books, and each bill keeps its own due day.
            </p>
          )}
          <p className="rounded-md bg-warning-soft px-1.5 py-1 text-body">
            {sale
              ? 'An issued invoice cannot be changed. A credit note corrects it. Nothing is sent until you send it.'
              : 'An issued invoice cannot be changed, only withdrawn. Nothing is sent until you send it.'}
          </p>
          {askLimit ? (
            <label className="flex items-start gap-1 text-body">
              <input
                type="checkbox"
                name="acceptLimit"
                className="mt-0.25 size-2 accent-primary"
                required
              />
              <span>
                Issue it all the same
                <span className="block text-body-sm text-danger">
                  {[
                    i.account?.onHold ? 'The account is on hold.' : null,
                    over
                      ? `They would owe ${formatMoney(after)}, over the ${formatMoney(i.account!.limitMinor)} limit.`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' ')}
                </span>
              </span>
            </label>
          ) : null}
          <FormError message={errorOf(fetcher.data)} />
          <DialogButtons busy={fetcher.state !== 'idle' || done}>
            Issue {i.nextNumber}
          </DialogButtons>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

const OTHER = 'Another reason…';

/** Design `invoice-credit`: owners give back all or part of a typed invoice. */
export function CreditNoteDialog({ invoice: i }: { invoice: Invoice }) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const recordId = useRecordId(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline">Credit note…</Button>
      </ModalTrigger>
      <ModalContent
        title={`Credit note for ${i.number}`}
        description="The invoice stays as it is. The customer owes less from today."
        className="max-w-80"
      >
        {open ? <CreditFields invoice={i} recordId={recordId} fetcher={fetcher} /> : null}
      </ModalContent>
    </Modal>
  );
}

function CreditFields({
  invoice: i,
  recordId,
  fetcher,
}: {
  invoice: Invoice;
  recordId: string;
  fetcher: ReturnType<typeof useFetcher<ActionResult>>;
}) {
  const canOpenCustomer = usePermissions().includes('customers:manage');
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [why, setWhy] = useState<string>('');
  const [other, setOther] = useState('');
  const lines = i.lines.map((l) => {
    const left = l.qtyMilli - l.creditedQtyMilli;
    const text = (typed[l.id] ?? '0').trim();
    const qtyMilli = text === '' ? 0 : readUnits(text);
    const back = qtyMilli ? creditOf(l, qtyMilli) : null;
    return {
      ...l,
      left,
      qtyMilli: qtyMilli ?? 0,
      minor: back ? back.netMinor + back.taxMinor : 0,
      bad: qtyMilli === null || qtyMilli > left,
    };
  });
  const minor = lines.reduce((n, l) => n + l.minor, 0);
  const reason = why === OTHER ? other.trim() : why;
  const left = (i.leftMinor ?? 0) - minor;
  const payload = JSON.stringify({
    id: recordId,
    day: i.today,
    reason,
    lines: lines.filter((l) => l.qtyMilli > 0).map((l) => ({ lineId: l.id, qtyMilli: l.qtyMilli })),
  });
  return (
    <fetcher.Form method="post" className="grid gap-2">
      <input type="hidden" name="intent" value="credit" />
      <input type="hidden" name="payload" value={payload} />
      <Table aria-label="What to give back">
        <TableHeader>
          <TableRow>
            <TableHead>What</TableHead>
            <TableHead className="text-right">Left</TableHead>
            <TableHead className="text-right">Give back</TableHead>
            <TableHead className="text-right">With tax</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {lines.map((l) => (
            <TableRow key={l.id} className="tabular-nums">
              <TableCell>
                {l.description}
                {l.bad ? (
                  <span className="block text-body-sm text-danger">
                    A quantity up to {unitsText(l.left)}
                  </span>
                ) : null}
              </TableCell>
              <TableCell className="text-right">{unitsText(l.left)}</TableCell>
              <TableCell className="text-right">
                <Input
                  aria-label={`Give back: ${l.description}`}
                  inputMode="decimal"
                  className="ml-auto w-10 text-right"
                  disabled={l.left === 0}
                  value={typed[l.id] ?? '0'}
                  onChange={(e) => setTyped((t) => ({ ...t, [l.id]: e.target.value }))}
                />
              </TableCell>
              <TableCell className="text-right">{formatMoney(l.minor)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => setTyped(Object.fromEntries(lines.map((l) => [l.id, unitsText(l.left)])))}
        >
          Give everything back
        </Button>
      </div>
      <div className="grid gap-0.5">
        <h3 className="text-body font-medium">Why</h3>
        <div role="group" aria-label="Why" className="flex flex-wrap gap-1">
          {[...CREDIT_NOTE_REASONS, OTHER].map((r) => (
            <button
              key={r}
              type="button"
              aria-pressed={r === why}
              onClick={() => setWhy(r)}
              className="h-4.5 rounded-full border bg-surface px-2 text-body transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary aria-pressed:border-primary aria-pressed:bg-primary-soft aria-pressed:text-primary"
            >
              {r}
            </button>
          ))}
        </div>
        {why === OTHER ? (
          <Input
            aria-label="Reason"
            maxLength={200}
            autoFocus
            value={other}
            onChange={(e) => setOther(e.target.value)}
          />
        ) : null}
      </div>
      <dl className="grid gap-1 text-body tabular-nums">
        <div className="flex justify-between">
          <dt className="text-muted-foreground">Owed on this invoice</dt>
          <dd>{formatMoney(i.leftMinor ?? 0)}</dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-muted-foreground">Credit note</dt>
          <dd>{formatMoney(0 - minor)}</dd>
        </div>
        <div className="flex justify-between border-t pt-1 text-title-sm font-semibold">
          <dt>{left < 0 ? 'Too much paid, stays on their account' : 'Still owes'}</dt>
          <dd>{formatMoney(Math.abs(left))}</dd>
        </div>
      </dl>
      <p className="rounded-md bg-info-soft px-1.5 py-1 text-body">
        They will not pay? Use{' '}
        {i.customer.id && canOpenCustomer ? (
          <Link
            to={`/customers/${i.customer.id}?tab=credit`}
            className="text-primary hover:underline"
          >
            Write off
          </Link>
        ) : (
          'Write off'
        )}{' '}
        on the customer’s page: that needs two people and keeps the sales tax.
      </p>
      <FormError message={errorOf(fetcher.data)} />
      <DialogButtons
        busy={fetcher.state !== 'idle'}
        disabled={minor <= 0 || !reason || lines.some((l) => l.bad)}
      >
        Give back {formatMoney(minor)}
      </DialogButtons>
    </fetcher.Form>
  );
}

/** E-mail the PDF. Without a mail service it says so instead. */
export function SendDialog({ invoice: i }: { invoice: Invoice }) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const recordId = useRecordId(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button>Send by e-mail…</Button>
      </ModalTrigger>
      <ModalContent
        title={`Send ${i.number}`}
        description="The PDF goes with a short text. Each e-mail is listed on this page."
      >
        {i.emailConfigured ? (
          <fetcher.Form method="post" className="grid gap-2">
            <input type="hidden" name="intent" value="send" />
            <input type="hidden" name="recordId" value={recordId} />
            <TextField
              id="send-to"
              name="to"
              type="email"
              label="To"
              defaultValue={i.customer.email ?? ''}
              maxLength={200}
              autoComplete="off"
              required
            />
            {i.creditNotes.length ? (
              <div className="grid gap-0.5">
                <label htmlFor="send-what" className="text-body font-medium">
                  What
                </label>
                <select
                  id="send-what"
                  name="creditNoteId"
                  className="h-4.5 rounded-md border bg-surface px-1 text-body"
                >
                  <option value="">Invoice {i.number}</option>
                  {i.creditNotes.map((n) => (
                    <option key={n.id} value={n.id}>
                      Credit note {n.number}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
            <FormError message={errorOf(fetcher.data)} />
            <DialogButtons busy={fetcher.state !== 'idle'}>Send</DialogButtons>
          </fetcher.Form>
        ) : (
          <p className="rounded-md bg-warning-soft px-1.5 py-1 text-body">
            E-mail is not set up here, so nothing would be sent. Download the PDF and send it
            yourself.
          </p>
        )}
      </ModalContent>
    </Modal>
  );
}

/** An invoice for bills has nothing in the books: it can be taken back, and its bills go on another. */
export function WithdrawDialog({ invoice: i }: { invoice: Invoice }) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline">Withdraw…</Button>
      </ModalTrigger>
      <ModalContent
        title={`Withdraw ${i.number}?`}
        description="It keeps its number and stays here, marked withdrawn. Its bills can go on another invoice; what they owe does not change."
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

const DISCARD = {
  draft: 'It was never issued: it has no number and is in no report.',
  quotation: 'It was never sent: it has no number, and nobody outside has seen it.',
  change: 'What was sent stays as it is, and its link too.',
};

export function DiscardDialog({ what = 'draft' }: { what?: 'draft' | 'quotation' | 'change' }) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="ghost">Throw away</Button>
      </ModalTrigger>
      <ModalContent title={`Throw this ${what} away?`} description={DISCARD[what]}>
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="discard" />
          <FormError message={errorOf(fetcher.data)} />
          <DialogButtons busy={fetcher.state !== 'idle'}>Throw away</DialogButtons>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}
