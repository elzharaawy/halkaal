import { MANUAL_STATUS_LABEL, type ManualEntry } from '@tably/domain';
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
import { AlertTriangle, ArrowLeft, Check } from 'lucide-react';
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
import { side } from '../lib/finance';
import { api, apiOrThrow } from '../lib/api.server';
import { formatMoney } from '../lib/money';
import { day } from '../lib/reports';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/finance-manual';

export const meta: Route.MetaFunction = () => [{ title: 'Manual entry · Tably HQ' }];
export const handle: PageHandle = {
  section: 'Finance · Journal',
  title: 'Manual entry',
  titleFrom: (d) => {
    const m = (d as { manual?: ManualEntry } | undefined)?.manual;
    if (!m) return null;
    const what = m.cancels
      ? { change: 'Opposite of a changed entry', delete: 'Opposite of a deleted entry' }[m.cancels]
      : m.kind === 'reversal'
        ? 'Reversal'
        : m.form === 'transfer'
          ? 'Balance transfer'
          : 'Manual entry';
    return m.entry ? `${what} ${m.entry.ref}` : what;
  },
};

export async function loader({ params, context }: Route.LoaderArgs) {
  const manual = await apiOrThrow<ManualEntry>(context, `/manual-entries/${params.id}`);
  return { manual };
}

export async function action({
  request,
  params,
  context,
}: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const intent = String(form.get('intent'));
  if (!['approve', 'reject', 'withdraw'].includes(intent)) return fail('Something went wrong');
  const body =
    intent === 'reject' ? { reason: String(form.get('reason') ?? '').trim() } : undefined;
  const done = await api(context, `/manual-entries/${params.id}/${intent}`, {
    method: 'POST',
    ...(body ? { body } : {}),
  });
  return done.ok ? { ok: true } : fail(done.error?.message ?? 'Something went wrong');
}

const STATUS_TONE = {
  draft: 'neutral',
  pending: 'warning',
  posted: 'success',
  rejected: 'danger',
  withdrawn: 'neutral',
} as const;

function Rule({ label, ok, children }: { label: string; ok: boolean; children: string }) {
  return (
    <div className="flex items-center justify-between gap-2 py-0.5">
      <dt className="text-body text-muted-foreground">{label}</dt>
      <dd className="flex items-center gap-0.5 text-body">
        {ok ? (
          <Check aria-hidden className="size-2 text-success" />
        ) : (
          <AlertTriangle aria-hidden className="size-2 text-warning" />
        )}
        {children}
      </dd>
    </div>
  );
}

export default function ManualEntryPage({ loaderData }: Route.ComponentProps) {
  const m = loaderData.manual;
  const clock = useClockOf()(m.locationId);
  const fetcher = useFetcher<typeof action>();
  const busy = fetcher.state !== 'idle';
  const balanced = m.debitMinor === m.creditMinor && m.debitMinor > 0;
  const periodOpen = m.status === 'posted' || !m.lockedThrough || m.entryDate > m.lockedThrough;
  const systemUsed = m.lines.some((l) => l.isSystem);
  return (
    <div className="grid gap-3">
      <PageHeader
        description={m.description}
        actions={
          <>
            <Link
              to="/finance/journal"
              className="mr-1 flex items-center gap-0.5 text-body text-primary hover:underline"
            >
              <ArrowLeft aria-hidden className="size-2" /> Journal
            </Link>
            {m.canEdit ? (
              <fetcher.Form method="post">
                <input type="hidden" name="intent" value="withdraw" />
                <Button type="submit" variant="ghost" disabled={busy}>
                  Withdraw
                </Button>
              </fetcher.Form>
            ) : null}
            {m.canEdit && m.status === 'draft' ? (
              <Button asChild variant="outline">
                <Link to={`/finance/journal/new?draft=${m.id}`}>Edit draft</Link>
              </Button>
            ) : null}
            {m.canDecide ? (
              <>
                <Reject />
                <fetcher.Form method="post">
                  <input type="hidden" name="intent" value="approve" />
                  <Button type="submit" disabled={busy}>
                    <Check aria-hidden /> Approve and post
                  </Button>
                </fetcher.Form>
              </>
            ) : null}
            {m.entry ? (
              <Button asChild variant="outline">
                <Link to={`/finance/journal/${m.entry.id}`}>Open {m.entry.ref}</Link>
              </Button>
            ) : null}
          </>
        }
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusPill tone={STATUS_TONE[m.status]}>{MANUAL_STATUS_LABEL[m.status]}</StatusPill>
          <span className="text-body text-muted-foreground">
            Typed by {m.requestedByName} · {clock.dateTime(m.requestedAt)}
            {m.decidedByName && m.decidedAt
              ? ` · ${m.status === 'posted' ? (m.submittedAt !== m.decidedAt ? 'approved' : 'posted') : m.status} by ${m.decidedByName} · ${clock.dateTime(m.decidedAt)}`
              : ''}
          </span>
        </div>
        <span className="text-body text-muted-foreground">
          Entry date {day(m.entryDate)}
          {m.autoReverseOn ? ` · reverses on ${day(m.autoReverseOn)}` : ''}
        </span>
      </div>
      {m.status === 'pending' ? (
        <p
          role="status"
          className="flex items-center gap-1 rounded-md bg-warning-soft px-2 py-1.5 text-body text-foreground"
        >
          <AlertTriangle aria-hidden className="size-2 shrink-0 text-warning" />
          <span>
            <strong>Waiting for approval.</strong> It was typed when entries over a limit needed a
            second person. Nothing is in the books until someone with finance approval approves it.
          </span>
        </p>
      ) : null}
      {m.status === 'rejected' && m.rejectReason ? (
        <p role="status" className="rounded-md bg-danger-soft px-2 py-1.5 text-body text-danger">
          Rejected: {m.rejectReason}
        </p>
      ) : null}
      {fetcher.data && !fetcher.data.ok ? <FormError message={fetcher.data.error} /> : null}
      <Card className="overflow-hidden p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Account</TableHead>
              <TableHead>Location</TableHead>
              <TableHead>Memo</TableHead>
              <TableHead className="text-right">Debit</TableHead>
              <TableHead className="text-right">Credit</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {m.lines.map((l, i) => (
              <TableRow key={i}>
                <TableCell>
                  <span className="tabular-nums">{l.code}</span> {l.name}
                </TableCell>
                <TableCell>{m.locationName ?? 'Whole business'}</TableCell>
                <TableCell className="text-muted-foreground">{l.memo ?? ''}</TableCell>
                <TableCell className="text-right tabular-nums">{side(l.debitMinor)}</TableCell>
                <TableCell className="text-right tabular-nums">{side(l.creditMinor)}</TableCell>
              </TableRow>
            ))}
            <TableRow className="font-semibold">
              <TableCell />
              <TableCell />
              <TableCell>Total</TableCell>
              <TableCell className="text-right tabular-nums">{formatMoney(m.debitMinor)}</TableCell>
              <TableCell className="text-right tabular-nums">
                {formatMoney(m.creditMinor)}
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </Card>
      <div className="grid items-start gap-3 lg:grid-cols-2">
        <Card>
          <CardContent className="grid gap-1 pt-2">
            <p className="text-title-sm font-semibold">Description</p>
            <p className="text-body">{m.note ?? m.description}</p>
            {m.reverses ? (
              <p className="text-body">
                Reverses{' '}
                <Link
                  to={`/finance/journal/${m.reverses.id}`}
                  className="text-primary hover:underline"
                >
                  {m.reverses.ref}
                </Link>
              </p>
            ) : null}
            {m.corrects ? (
              <p className="text-body">
                Corrects{' '}
                <Link
                  to={`/finance/journal/${m.corrects.id}`}
                  className="text-primary hover:underline"
                >
                  {m.corrects.ref}
                </Link>
              </p>
            ) : null}
            {m.autoReversal ? (
              <p className="text-body">
                {m.cancels ? 'Its automatic reversal is cancelled by' : 'Reversed automatically by'}{' '}
                <Link
                  to={`/finance/journal/${m.autoReversal.id}`}
                  className="text-primary hover:underline"
                >
                  {m.autoReversal.ref}
                </Link>
              </p>
            ) : null}
          </CardContent>
        </Card>
        <Card>
          <CardContent className="grid gap-1 pt-2">
            <p className="text-title-sm font-semibold">Rules</p>
            <dl>
              <Rule label="Balanced" ok={balanced}>
                {balanced ? 'Yes' : 'No'}
              </Rule>
              <Rule label="System accounts (inventory, tips, clearing)" ok={!systemUsed}>
                {systemUsed ? 'Used' : 'Not used'}
              </Rule>
              <Rule label="Period" ok={periodOpen}>
                {m.status === 'posted' || !m.lockedThrough
                  ? 'Open'
                  : `${periodOpen ? 'Open, l' : 'L'}ocked up to ${day(m.lockedThrough)}`}
              </Rule>
            </dl>
          </CardContent>
        </Card>
      </div>
      <p className="text-body text-muted-foreground">
        Posted entries are never edited in place: Change or Delete on the entry posts its opposite,
        and both stay on record.
      </p>
    </div>
  );
}

function Reject() {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline">Reject</Button>
      </ModalTrigger>
      <ModalContent
        title="Reject this entry"
        description="Nothing posts. The person who typed it sees your reason."
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="reject" />
          <TextField id="reject-reason" name="reason" label="Reason" maxLength={200} required />
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" variant="destructive" disabled={fetcher.state !== 'idle'}>
              Reject
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}
