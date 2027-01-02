import { formatMinor, hoursLabel, type TimeChange, type Timesheets } from '@tably/domain';
import {
  Avatar,
  Button,
  Modal,
  ModalClose,
  ModalContent,
  ModalFooter,
  ModalTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StatTile,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { AlertTriangle, Check, ChevronRight, Plus } from 'lucide-react';
import { Link, useFetcher, useNavigate } from 'react-router';
import {
  FormError,
  PageHeader,
  StaffTabs,
  TextField,
  fail,
  useDialogState,
  type ActionResult,
} from '../components/bits';
import { api } from '../lib/api.server';
import { dayLabel, periodLabel, spanLabel, STATUS_PILL } from '../lib/timesheets';
import { loadTimesheets, timesheetVenue } from '../lib/timesheets.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/timesheets';

export const meta: Route.MetaFunction = () => [{ title: 'Timesheets · Tably HQ' }];

export const handle: PageHandle = {
  section: 'Staff',
  title: 'Timesheets',
  titleFrom: (data) => {
    const period = (data as { sheets?: Timesheets } | undefined)?.sheets?.period;
    return period ? `Timesheets: ${periodLabel(period)}` : null;
  },
};

export async function loader({ request, context }: Route.LoaderArgs) {
  return { sheets: await loadTimesheets(request, context) };
}

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const venue = await timesheetVenue(request, context);
  let result;
  switch (text(form, 'intent')) {
    case 'add-period':
      result = await api(context, `/businesses/${venue.businessId}/pay-periods`, {
        method: 'POST',
        body: {
          startsOn: text(form, 'startsOn'),
          endsOn: text(form, 'endsOn'),
          payDate: text(form, 'payDate'),
        },
      });
      break;
    case 'approve':
      result = await api(context, `/locations/${venue.id}/timesheets/approve`, {
        method: 'POST',
        body: { periodId: text(form, 'periodId'), membershipIds: form.getAll('membershipId') },
      });
      break;
    case 'approve-period':
      result = await api(context, `/pay-periods/${text(form, 'periodId')}/approve`, {
        method: 'POST',
      });
      break;
    case 'approve-edit':
      result = await api(context, `/time-entry-changes/${text(form, 'changeId')}/approve`, {
        method: 'POST',
      });
      break;
    case 'reject-edit':
      result = await api(context, `/time-entry-changes/${text(form, 'changeId')}/reject`, {
        method: 'POST',
        body: { reason: text(form, 'reason') },
      });
      break;
    default:
      return fail('Unknown action');
  }
  return result.ok ? { ok: true } : fail(result.error?.message ?? 'Something went wrong');
}

function AddPeriod() {
  const fetcher = useFetcher<typeof action>({ key: 'add-period' });
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline">
          <Plus aria-hidden /> Pay period
        </Button>
      </ModalTrigger>
      <ModalContent
        title="Add a pay period"
        description="The days whose time is paid together. Periods never overlap."
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="add-period" />
          <div className="grid grid-cols-3 gap-2">
            <TextField id="period-start" name="startsOn" type="date" label="First day" required />
            <TextField id="period-end" name="endsOn" type="date" label="Last day" required />
            <TextField id="period-pay" name="payDate" type="date" label="Pay day" required />
          </div>
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button variant="outline" type="button">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={fetcher.state !== 'idle'}>
              Add pay period
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

function RejectEdit({ change }: { change: TimeChange }) {
  const fetcher = useFetcher<typeof action>({ key: `reject-${change.id}` });
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline">Reject</Button>
      </ModalTrigger>
      <ModalContent
        title="Reject this edit"
        description={`${change.personName}'s time stays as it was clocked. Say why.`}
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="reject-edit" />
          <input type="hidden" name="changeId" value={change.id} />
          <TextField
            id={`reject-${change.id}`}
            name="reason"
            label="Reason"
            required
            minLength={3}
          />
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button variant="outline" type="button">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={fetcher.state !== 'idle'}>
              Reject edit
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

/** An edit typed by someone who manages staff but does not approve time (design: "Marco Rossi · edit waiting"). */
function EditWaiting({
  change,
  timezone,
  canApprove,
  own,
}: {
  change: TimeChange;
  timezone: string;
  canApprove: boolean;
  /** An edit of the signed-in person's own hours, which another approver decides. */
  own: boolean;
}) {
  const approve = useFetcher<typeof action>();
  return (
    <section
      aria-label={`${change.personName} edit waiting`}
      className="overflow-hidden rounded-lg border bg-surface"
    >
      <div className="flex flex-wrap items-center justify-between gap-1 px-2.5 py-1.5">
        <h2 className="text-title-sm font-semibold">{change.personName} · edit waiting</h2>
        {canApprove && own ? (
          <p className="text-body-sm text-muted-foreground">
            Your own hours: another approver decides
          </p>
        ) : canApprove ? (
          <div className="flex gap-1">
            <RejectEdit change={change} />
            <approve.Form method="post">
              <input type="hidden" name="intent" value="approve-edit" />
              <input type="hidden" name="changeId" value={change.id} />
              <Button type="submit" disabled={approve.state !== 'idle'}>
                Approve edit
              </Button>
            </approve.Form>
          </div>
        ) : null}
      </div>
      <FormError message={approve.data && !approve.data.ok ? approve.data.error : null} />
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Shift</TableHead>
            <TableHead>Clocked</TableHead>
            <TableHead>Changed to</TableHead>
            <TableHead>Reason</TableHead>
            <TableHead>By</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow>
            <TableCell>
              {dayLabel(change.tradingDay)}
              {change.jobRoleName ? ` · ${change.jobRoleName}` : ''}
            </TableCell>
            <TableCell className="tabular-nums">{spanLabel(change.before, timezone)}</TableCell>
            <TableCell className="tabular-nums">{spanLabel(change.after, timezone)}</TableCell>
            <TableCell>{change.reason}</TableCell>
            <TableCell>{change.requestedByName}</TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </section>
  );
}

export default function TimesheetsPage({ loaderData }: Route.ComponentProps) {
  const { sheets } = loaderData;
  const navigate = useNavigate();
  const approve = useFetcher<typeof action>({ key: 'approve-timesheets' });
  const closePeriod = useFetcher<typeof action>({ key: 'approve-period' });
  const period = sheets.period;
  // Nobody approves their own timesheet: another approver does (an owner may, and it shows as self-approved).
  const ready = sheets.rows.filter(
    (r) => r.status === 'ready' && (!r.isYou || sheets.canApproveOwn),
  );
  const ownWaiting = sheets.rows.some(
    (r) => r.status === 'ready' && r.isYou && !sheets.canApproveOwn,
  );
  const open = period?.status === 'open';
  const allApproved = sheets.rows.length > 0 && sheets.rows.every((r) => r.status === 'approved');
  const query = period ? `?period=${period.id}` : '';
  return (
    <>
      <PageHeader
        description={`Hours at ${sheets.locationName}, by pay period.`}
        actions={
          <>
            {sheets.periods.length ? (
              <Select
                value={period?.id}
                onValueChange={(id) => void navigate(`/timesheets?period=${id}`)}
              >
                <SelectTrigger aria-label="Pay period" className="w-auto min-w-20">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {sheets.periods.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {periodLabel(p)}
                      {p.status === 'open' ? '' : ' · approved'}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
            {sheets.canSeePay ? <AddPeriod /> : null}
            {period ? (
              <Button asChild variant="outline">
                <a href={`/timesheets/export${query}`} download>
                  Export CSV
                </a>
              </Button>
            ) : null}
            {period && open && sheets.canApprove ? (
              <approve.Form method="post">
                <input type="hidden" name="intent" value="approve" />
                <input type="hidden" name="periodId" value={period.id} />
                {ready.map((r) => (
                  <input
                    key={r.membershipId}
                    type="hidden"
                    name="membershipId"
                    value={r.membershipId}
                  />
                ))}
                <Button type="submit" disabled={!ready.length || approve.state !== 'idle'}>
                  <Check aria-hidden /> Approve {ready.length} timesheet
                  {ready.length === 1 ? '' : 's'}
                </Button>
              </approve.Form>
            ) : null}
            {period && open && sheets.canSeePay && allApproved ? (
              <closePeriod.Form method="post">
                <input type="hidden" name="intent" value="approve-period" />
                <input type="hidden" name="periodId" value={period.id} />
                <Button type="submit" disabled={closePeriod.state !== 'idle'}>
                  Lock for payroll
                </Button>
              </closePeriod.Form>
            ) : null}
          </>
        }
      />
      <StaffTabs />
      <FormError message={approve.data && !approve.data.ok ? approve.data.error : null} />
      <FormError
        message={closePeriod.data && !closePeriod.data.ok ? closePeriod.data.error : null}
      />
      {ownWaiting && sheets.canApprove ? (
        <p role="note" className="text-body-sm text-muted-foreground">
          Your own timesheet is not in Approve: another manager who approves time approves it.
        </p>
      ) : null}
      {sheets.warnings.map((w) => (
        <p
          key={w}
          role="note"
          className="rounded-md bg-warning-soft px-1.5 py-1 text-sm text-warning"
        >
          {w}
        </p>
      ))}
      {!period ? (
        <p className="rounded-lg border bg-surface p-3 text-muted-foreground">
          {sheets.canSeePay
            ? 'Add a pay period to see timesheets.'
            : 'No pay period yet: whoever runs payroll adds one.'}
        </p>
      ) : (
        <>
          {!open ? (
            <p role="note" className="rounded-md bg-info-soft px-1.5 py-1 text-sm text-info">
              Approved for payroll{period.approvedByName ? ` by ${period.approvedByName}` : ''}. Its
              time is locked.
            </p>
          ) : null}
          <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
            <StatTile
              label="Hours worked"
              value={hoursLabel(sheets.totals.workedSeconds)}
              detail={`Rota: ${hoursLabel(sheets.totals.rotaSeconds)} h`}
            />
            <StatTile
              label="Overtime"
              value={`${hoursLabel(sheets.totals.overtimeSeconds)} h`}
              detail="Federal rule: over 40 h a week"
            />
            {sheets.canSeePay ? (
              <StatTile
                label="Gross pay estimate"
                value={
                  sheets.totals.grossMinor === null ? '—' : formatMinor(sheets.totals.grossMinor)
                }
                detail="Before payroll taxes; Gusto calculates the real amount"
              />
            ) : null}
            <StatTile
              label="Needs a look"
              value={sheets.totals.needsLook}
              detail="Open clock-ins, missed breaks, edits waiting"
            />
          </div>
          <Table aria-label="Timesheets">
            <TableHeader>
              <TableRow>
                <TableHead>Staff</TableHead>
                <TableHead className="text-right">Shifts</TableHead>
                <TableHead className="text-right">Rota</TableHead>
                <TableHead className="text-right">Regular</TableHead>
                <TableHead className="text-right">Overtime</TableHead>
                <TableHead>Breaks</TableHead>
                {sheets.canSeePay ? (
                  <>
                    <TableHead className="text-right">Gross estimate</TableHead>
                    <TableHead className="text-right">Tips</TableHead>
                  </>
                ) : null}
                <TableHead>Status</TableHead>
                <TableHead>
                  <span className="sr-only">Open</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sheets.rows.length === 0 ? (
                <TableRow>
                  <TableCell
                    colSpan={sheets.canSeePay ? 10 : 8}
                    className="text-center text-muted-foreground"
                  >
                    Nobody clocked in at {sheets.locationName} in this period.
                  </TableCell>
                </TableRow>
              ) : null}
              {sheets.rows.map((r) => {
                const pill = STATUS_PILL[r.status];
                return (
                  <TableRow key={r.membershipId}>
                    <TableCell>
                      <Link
                        to={`/timesheets/${r.membershipId}${query}`}
                        className="flex items-center gap-1 font-medium hover:underline"
                      >
                        <Avatar name={r.name} size="sm" />
                        {r.name}
                      </Link>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{r.shifts}</TableCell>
                    <TableCell className="text-right tabular-nums text-muted-foreground">
                      {hoursLabel(r.rotaSeconds)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {hoursLabel(r.regularSeconds)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {hoursLabel(r.overtimeSeconds)}
                    </TableCell>
                    <TableCell>
                      {r.missedBreaks ? (
                        <span className="flex items-center gap-0.5">
                          <AlertTriangle aria-hidden className="size-2 text-warning" /> Missed{' '}
                          {r.missedBreaks}
                        </span>
                      ) : (
                        <span className="flex items-center gap-0.5">
                          <Check aria-hidden className="size-2 text-success" /> Taken
                        </span>
                      )}
                    </TableCell>
                    {sheets.canSeePay ? (
                      <TableCell className="text-right tabular-nums">
                        {r.grossMinor === null ? (
                          <span className="text-muted-foreground">No rate</span>
                        ) : (
                          formatMinor(r.grossMinor)
                        )}
                      </TableCell>
                    ) : null}
                    {sheets.canSeePay ? (
                      <TableCell className="text-right tabular-nums">
                        {formatMinor(r.tipsMinor ?? 0)}
                      </TableCell>
                    ) : null}
                    <TableCell>
                      <StatusPill tone={pill.tone}>{pill.label(r)}</StatusPill>
                    </TableCell>
                    <TableCell className="text-right">
                      <Link
                        to={`/timesheets/${r.membershipId}${query}`}
                        aria-label={`Open ${r.name}'s timesheet`}
                      >
                        <ChevronRight aria-hidden className="size-2" />
                      </Link>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </>
      )}
      {sheets.pending.map((c) => (
        <EditWaiting
          key={c.id}
          change={c}
          timezone={sheets.timezone}
          canApprove={sheets.canApprove}
          own={
            !sheets.canApproveOwn &&
            sheets.rows.some((r) => r.isYou && r.membershipId === c.membershipId)
          }
        />
      ))}
      <p className="text-body-sm text-muted-foreground">
        Every change to clocked time is an edit with a reason, kept on record. Once every timesheet
        is approved, Lock for payroll freezes the period&apos;s time.
      </p>
    </>
  );
}
