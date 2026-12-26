import {
  CANCEL_LABEL,
  journalSourceLabel,
  type CancelledEntry,
  type JournalEntryDetail,
} from '@tably/domain';
import {
  Button,
  Card,
  CardContent,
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
} from '@tably/ui';
import { OrderLink } from '../components/order-panel';
import { ArrowLeft, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link, useFetcher } from 'react-router';
import {
  FormError,
  PageHeader,
  TextField,
  fail,
  useDialogState,
  type ActionResult,
} from '../components/bits';
import { useClockOf } from '../components/location-clock';
import { side, sourcePath, sourceTone } from '../lib/finance';
import { api, apiOrThrow } from '../lib/api.server';
import { formatMoney } from '../lib/money';
import { day } from '../lib/reports';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/finance-entry';

export const meta: Route.MetaFunction = ({ data }) => [
  { title: `${data?.detail.entry.ref ?? 'Journal entry'} · Tably HQ` },
];
export const handle: PageHandle = {
  section: 'Finance · Journal',
  title: 'Journal entry',
  titleFrom: (d) => (d as { detail?: JournalEntryDetail } | undefined)?.detail?.entry.ref ?? null,
};

export async function loader({ params, context }: Route.LoaderArgs) {
  const detail = await apiOrThrow<JournalEntryDetail>(context, `/journal-entries/${params.id}`);
  return { detail };
}

/** Delete a posted manual entry: posts its opposite. */
export async function action({
  request,
  params,
  context,
}: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const done = await api<CancelledEntry>(context, `/journal-entries/${params.id}/delete`, {
    method: 'POST',
    body: {
      entryDate: String(form.get('entryDate') ?? ''),
      reason: String(form.get('reason') ?? '').trim(),
    },
  });
  return done.ok ? { ok: true } : fail(done.error?.message ?? 'Could not delete the entry');
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2 py-0.5">
      <dt className="text-body text-muted-foreground">{label}</dt>
      <dd className="text-right text-body">{children}</dd>
    </div>
  );
}

export default function JournalEntryPage({ loaderData }: Route.ComponentProps) {
  const d = loaderData.detail;
  const e = d.entry;
  const clock = useClockOf()(e.locationId);
  const path = sourcePath(d);
  const debits = d.lines.reduce((s, l) => s + l.debitMinor, 0);
  const credits = d.lines.reduce((s, l) => s + l.creditMinor, 0);
  return (
    <div className="grid gap-3">
      <PageHeader
        description={`${e.description} · posted to the ledger, never edited in place`}
        actions={
          <>
            <Link
              to="/finance/journal"
              className="mr-1 flex items-center gap-0.5 text-body text-primary hover:underline"
            >
              <ArrowLeft aria-hidden className="size-2" /> Journal
            </Link>
            {d.canDelete ? <Delete entryDate={e.entryDate} entryRef={e.ref} /> : null}
            {d.canChange ? (
              <Button asChild variant="outline">
                <Link to={`/finance/journal/${e.id}/change`}>
                  <Pencil aria-hidden /> Change
                </Link>
              </Button>
            ) : null}
          </>
        }
      />
      {d.cancellation ? <Cancelled c={d.cancellation} entryId={e.id} /> : null}
      {d.corrects ? (
        <p className="text-body">
          Corrects{' '}
          <Link to={`/finance/journal/${d.corrects.id}`} className="text-primary hover:underline">
            {d.corrects.ref}
          </Link>
        </p>
      ) : null}
      <div className="grid items-start gap-3 lg:grid-cols-[1fr_360px]">
        <Card className="overflow-hidden p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Account</TableHead>
                <TableHead>Memo</TableHead>
                <TableHead className="text-right">Debit</TableHead>
                <TableHead className="text-right">Credit</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {d.lines.map((l) => (
                <TableRow key={l.lineNo}>
                  <TableCell>
                    <Link
                      to={`/finance/ledger?account=${l.accountId}&range=custom&from=${e.entryDate}&to=${e.entryDate}`}
                      className="hover:underline"
                    >
                      <span className="tabular-nums">{l.code}</span> {l.name}
                    </Link>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{l.memo ?? ''}</TableCell>
                  <TableCell className="text-right tabular-nums">{side(l.debitMinor)}</TableCell>
                  <TableCell className="text-right tabular-nums">{side(l.creditMinor)}</TableCell>
                </TableRow>
              ))}
              <TableRow className="font-semibold">
                <TableCell>Totals</TableCell>
                <TableCell />
                <TableCell className="text-right tabular-nums">{formatMoney(debits)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatMoney(credits)}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </Card>
        <Card>
          <CardContent className="grid gap-1 pt-2">
            <p className="text-title-sm font-semibold">{e.ref}</p>
            <dl className="divide-y divide-border">
              <Fact label="Date">{day(e.entryDate)}</Fact>
              <Fact label="Source">
                <StatusPill tone={sourceTone(e.sourceType)}>
                  {journalSourceLabel(e.sourceType)}
                </StatusPill>
              </Fact>
              {d.source && (path || d.source.label !== journalSourceLabel(e.sourceType)) ? (
                <Fact label="From">
                  {path ? (
                    <Link to={path} className="text-primary hover:underline">
                      {d.source.label}
                    </Link>
                  ) : (
                    d.source.label
                  )}
                </Fact>
              ) : null}
              {e.sourceId && (e.sourceType === 'order' || e.sourceType === 'stock_sale') ? (
                <Fact label="Order">
                  <OrderLink id={e.sourceId}>See the bill</OrderLink>
                </Fact>
              ) : null}
              <Fact label="Location">{e.locationName ?? 'Whole business'}</Fact>
              <Fact label="Posted">{clock.dateTime(e.postedAt)}</Fact>
              {d.reverses ? (
                <Fact label="Reverses">
                  <Link
                    to={`/finance/journal/${d.reverses.id}`}
                    className="text-primary hover:underline"
                  >
                    {d.reverses.ref}
                  </Link>
                </Fact>
              ) : null}
              {d.reversedBy.map((r) => (
                <Fact key={r.id} label="Reversed by">
                  <Link to={`/finance/journal/${r.id}`} className="text-primary hover:underline">
                    {r.ref}
                  </Link>{' '}
                  on {day(r.entryDate)}
                </Fact>
              ))}
            </dl>
            <p
              className={
                debits === credits
                  ? 'rounded-md bg-success-soft px-1.5 py-1 text-body text-success'
                  : 'rounded-md bg-danger-soft px-1.5 py-1 text-body text-danger'
              }
            >
              {debits === credits
                ? `Balanced: debits equal credits, ${formatMoney(debits)}.`
                : `Out of balance by ${formatMoney(Math.abs(debits - credits))}.`}
            </p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

/** What happened to a changed or deleted entry: who, when, why, and every entry it left. */
function Cancelled({
  c,
  entryId,
}: {
  c: NonNullable<JournalEntryDetail['cancellation']>;
  entryId: string;
}) {
  const clock = useClockOf()(null);
  const entries = [
    ['The entry', c.original],
    ['Its opposite', c.opposite],
    ['Its automatic reversal', c.autoReversal],
    ['The opposite of that', c.autoOpposite],
    ['Corrected entry', c.corrected],
  ] as const;
  return (
    <div
      role="status"
      aria-label={CANCEL_LABEL[c.how]}
      className="grid gap-1 rounded-md bg-warning-soft px-2 py-1.5 text-body text-foreground"
    >
      <p>
        <strong>{CANCEL_LABEL[c.how]}</strong> by {c.byName} · {clock.dateTime(c.at)} · {c.reason}
      </p>
      <p className="flex flex-wrap gap-x-2 gap-y-0.5">
        {entries.map(([label, link]) =>
          link ? (
            <span key={label}>
              {label}:{' '}
              {link.id === entryId ? (
                `${link.ref} (this one)`
              ) : (
                <Link to={`/finance/journal/${link.id}`} className="text-primary hover:underline">
                  {link.ref}
                </Link>
              )}
            </span>
          ) : null,
        )}
      </p>
    </div>
  );
}

function Delete({ entryDate, entryRef }: { entryDate: string; entryRef: string }) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const [sure, setSure] = useState(false);
  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        setSure(false);
        setOpen(o);
      }}
    >
      <ModalTrigger asChild>
        <Button variant="outline">
          <Trash2 aria-hidden /> Delete
        </Button>
      </ModalTrigger>
      <ModalContent
        title={`Delete ${entryRef}`}
        description="Posts the opposite entry, also of its automatic reversal. Both stay on record; this cannot be undone."
      >
        <fetcher.Form method="post" className="grid gap-2">
          <TextField id="delete-reason" name="reason" label="Reason" maxLength={200} required />
          <TextField
            id="delete-date"
            name="entryDate"
            label="Date of the opposite entry"
            hint="The day of the entry, or later when its month is locked."
            type="date"
            min={entryDate}
            defaultValue={entryDate}
            required
          />
          <label className="flex items-center gap-1 text-body">
            <input
              type="checkbox"
              checked={sure}
              onChange={(e) => setSure(e.target.checked)}
              className="size-2 accent-primary"
            />
            Take {entryRef} out of the books
          </label>
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </ModalClose>
            <Button
              type="submit"
              variant="destructive"
              disabled={!sure || fetcher.state !== 'idle'}
            >
              Delete entry
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}
