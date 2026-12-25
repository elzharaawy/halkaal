import {
  durationLabel,
  formatMinor,
  hoursLabel,
  localDateTime,
  wallTimeInstant,
  type PersonTimesheet,
  type TimeChange,
  type TimeChangeResult,
  type TimesheetEntry,
} from '@tably/domain';
import {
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
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { ArrowLeft } from 'lucide-react';
import { Link, useFetcher } from 'react-router';
import {
  Field,
  FormError,
  PageHeader,
  StaffTabs,
  TextField,
  fail,
  useDialogState,
  usePermissions,
  type ActionResult,
} from '../components/bits';
import { api, apiOrThrow } from '../lib/api.server';
import { dayLabel, periodLabel, spanLabel, STATUS_PILL, wallClock } from '../lib/timesheets';
import { timesheetVenue } from '../lib/timesheets.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/timesheet';

export const meta: Route.MetaFunction = () => [{ title: 'Timesheet · Tably HQ' }];

export const handle: PageHandle = {
  section: 'Staff',
  title: 'Timesheet',
  titleFrom: (data) => {
    const sheet = (data as { sheet?: PersonTimesheet } | undefined)?.sheet;
    return sheet ? `${sheet.name}${sheet.period ? `: ${periodLabel(sheet.period)}` : ''}` : null;
  },
};

export async function loader({ request, context, params }: Route.LoaderArgs) {
  const venue = await timesheetVenue(request, context);
  const periodId = new URL(request.url).searchParams.get('period');
  const sheet = await apiOrThrow<PersonTimesheet>(
    context,
    `/locations/${venue.id}/timesheets/${params.membershipId}`,
    { query: { periodId } },
  );
  return { sheet };
}

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const tz = text(form, 'timezone');
  const at = (key: string) => {
    const v = text(form, key);
    return v ? wallTimeInstant(v, tz) : undefined;
  };
  const kind = text(form, 'kind');
  const body: Record<string, unknown> = {
    kind,
    clockedOutAt: at('clockedOutAt'),
    reason: text(form, 'reason'),
  };
  if (!body.clockedOutAt) return fail('Enter the clock-out time');
  if (kind === 'correct') {
    body.clockedInAt = at('clockedInAt');
    body.jobRoleId = text(form, 'jobRoleId') || null;
    const breaks = [];
    for (let i = 0; i < Number(text(form, 'breakCount')); i++) {
      const startedAt = at(`break.${i}.start`);
      const endedAt = at(`break.${i}.end`);
      const id = text(form, `break.${i}.id`) || undefined;
      // A new break left blank is not a break; an existing one always goes back.
      if (!id && !startedAt && !endedAt) continue;
      if (!startedAt || !endedAt) return fail('Give every break a start and an end');
      breaks.push({ id, startedAt, endedAt, paid: form.get(`break.${i}.paid`) === 'on' });
    }
    body.breaks = breaks;
  }
  const result = await api<TimeChangeResult>(
    context,
    `/time-entries/${text(form, 'entryId')}/changes`,
    { method: 'POST', body },
  );
  if (!result.ok) return fail(result.error?.message ?? 'Something went wrong');
  const { change, released } = result.data;
  const parts = [
    change.status === 'pending'
      ? 'Saved: the edit waits for a manager who approves time (never the person whose hours they are).'
      : 'Saved.',
  ];
  if (released.replayed)
    parts.push(
      `${released.replayed} held clock change${released.replayed === 1 ? '' : 's'} from the Relay replayed.`,
    );
  if (released.stillHeld) parts.push(`${released.stillHeld} still held: see Devices > Sync.`);
  return { ok: true, message: parts.join(' ') };
}

function Hidden({
  entry,
  timezone,
  kind,
}: {
  entry: TimesheetEntry;
  timezone: string;
  kind: string;
}) {
  return (
    <>
      <input type="hidden" name="entryId" value={entry.entryId} />
      <input type="hidden" name="timezone" value={timezone} />
      <input type="hidden" name="kind" value={kind} />
    </>
  );
}

function ReasonField({ id }: { id: string }) {
  return (
    <TextField
      id={id}
      name="reason"
      label="Reason"
      hint="Kept with the original times, with your name."
      required
      minLength={3}
      maxLength={500}
    />
  );
}

/** Close a forgotten clock-in: the time they left, and why. */
function CloseEntry({ entry, timezone }: { entry: TimesheetEntry; timezone: string }) {
  const fetcher = useFetcher<typeof action>({ key: `close-${entry.entryId}` });
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button size="sm">Close</Button>
      </ModalTrigger>
      <ModalContent
        title="Close this clock-in"
        description={`Clocked in ${dayLabel(entry.tradingDay)} at ${wallClock(entry.clockedInAt, timezone)} and never clocked out.`}
      >
        <fetcher.Form method="post" className="grid gap-2">
          <Hidden entry={entry} timezone={timezone} kind="close" />
          <TextField
            id={`close-out-${entry.entryId}`}
            name="clockedOutAt"
            type="datetime-local"
            label="Clocked out at"
            min={localDateTime(entry.clockedInAt, timezone)}
            required
          />
          <ReasonField id={`close-reason-${entry.entryId}`} />
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button variant="outline" type="button">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={fetcher.state !== 'idle'}>
              Close clock-in
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

/** Correct a closed entry: times, job role, breaks. */
function CorrectEntry({
  entry,
  timezone,
  jobRoles,
}: {
  entry: TimesheetEntry;
  timezone: string;
  jobRoles: PersonTimesheet['jobRoles'];
}) {
  const fetcher = useFetcher<typeof action>({ key: `correct-${entry.entryId}` });
  const [open, setOpen] = useDialogState(fetcher.data);
  const local = (iso: string | null) => (iso ? localDateTime(iso, timezone) : '');
  // Every break the entry has, plus one empty row to add a missed one.
  const rows = [...entry.breaks, null];
  const roles =
    entry.jobRoleId && !jobRoles.some((r) => r.id === entry.jobRoleId)
      ? [...jobRoles, { id: entry.jobRoleId, name: entry.jobRoleName ?? 'Job role' }]
      : jobRoles;
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button size="sm" variant="outline">
          Correct
        </Button>
      </ModalTrigger>
      <ModalContent
        title="Correct this shift"
        description="The original times stay on record next to the correction."
      >
        <fetcher.Form method="post" className="grid gap-2">
          <Hidden entry={entry} timezone={timezone} kind="correct" />
          <input type="hidden" name="breakCount" value={rows.length} />
          <div className="grid grid-cols-2 gap-2">
            <TextField
              id={`fix-in-${entry.entryId}`}
              name="clockedInAt"
              type="datetime-local"
              label="Clocked in"
              defaultValue={local(entry.clockedInAt)}
              required
            />
            <TextField
              id={`fix-out-${entry.entryId}`}
              name="clockedOutAt"
              type="datetime-local"
              label="Clocked out"
              defaultValue={local(entry.clockedOutAt)}
              required
            />
          </div>
          {roles.length ? (
            <Field label="Job role" htmlFor={`fix-role-${entry.entryId}`}>
              <Select name="jobRoleId" defaultValue={entry.jobRoleId ?? undefined}>
                <SelectTrigger id={`fix-role-${entry.entryId}`}>
                  <SelectValue placeholder="No job role" />
                </SelectTrigger>
                <SelectContent>
                  {roles.map((r) => (
                    <SelectItem key={r.id} value={r.id}>
                      {r.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          ) : null}
          <fieldset className="grid gap-1">
            <legend className="text-body-sm font-medium">Breaks</legend>
            {rows.map((b, i) => (
              <div key={b?.id ?? 'new'} className="grid grid-cols-[1fr_1fr_auto] items-end gap-1">
                <input type="hidden" name={`break.${i}.id`} value={b?.id ?? ''} />
                <TextField
                  id={`break-${entry.entryId}-${i}-start`}
                  name={`break.${i}.start`}
                  type="datetime-local"
                  label={b ? `Break ${i + 1} start` : 'Add a break: start'}
                  defaultValue={local(b?.startedAt ?? null)}
                  required={!!b}
                />
                <TextField
                  id={`break-${entry.entryId}-${i}-end`}
                  name={`break.${i}.end`}
                  type="datetime-local"
                  label="End"
                  defaultValue={local(b?.endedAt ?? null)}
                  required={!!b}
                />
                <label className="flex h-4.5 items-center gap-0.5 text-sm">
                  <input
                    type="checkbox"
                    name={`break.${i}.paid`}
                    defaultChecked={b?.paid ?? false}
                    className="size-2 accent-primary"
                  />
                  Paid
                </label>
              </div>
            ))}
            <p className="text-xs text-muted-foreground">
              To take a break out, set its end to its start.
            </p>
          </fieldset>
          <ReasonField id={`fix-reason-${entry.entryId}`} />
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button variant="outline" type="button">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={fetcher.state !== 'idle'}>
              Save correction
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

const CHANGE_STATUS: Record<
  TimeChange['status'],
  { tone: 'warning' | 'success' | 'danger'; label: string }
> = {
  pending: { tone: 'warning', label: 'Waiting' },
  applied: { tone: 'success', label: 'Applied' },
  rejected: { tone: 'danger', label: 'Rejected' },
};

/** Who changed what: the original times, the new ones, the reason and the decision. */
function ChangeHistory({ changes, timezone }: { changes: TimeChange[]; timezone: string }) {
  const at = (iso: string) =>
    new Date(iso).toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: timezone,
    });
  return (
    <ul aria-label="Changes" className="grid gap-0.5">
      {changes.map((c) => {
        const st = CHANGE_STATUS[c.status];
        return (
          <li key={c.id} className="text-body-sm text-muted-foreground">
            <StatusPill tone={st.tone} className="mr-0.5">
              {st.label}
            </StatusPill>
            {c.kind === 'close' ? 'Closed' : 'Corrected'} by {c.requestedByName} on{' '}
            {at(c.createdAt)}:{' '}
            <span className="tabular-nums">
              was {spanLabel(c.before, timezone)}, now {spanLabel(c.after, timezone)}
            </span>
            {c.before.breaks.length !== c.after.breaks.length ? ' (breaks changed)' : ''}. Reason: “
            {c.reason}”.
            {c.decidedByName && c.decidedByName !== c.requestedByName
              ? ` ${c.status === 'rejected' ? 'Rejected' : 'Approved'} by ${c.decidedByName}${c.rejectReason ? `: “${c.rejectReason}”` : ''}.`
              : ''}
            {c.selfApproved ? (
              <StatusPill tone="warning" className="ml-0.5">
                Self-approved by the owner
              </StatusPill>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

export default function TimesheetPage({ loaderData }: Route.ComponentProps) {
  const { sheet } = loaderData;
  const perms = usePermissions();
  const canEdit = perms.includes('time:approve') || perms.includes('staff:manage');
  const query = sheet.period ? `?period=${sheet.period.id}` : '';
  const row = sheet.row;
  const pill = row ? STATUS_PILL[row.status] : null;
  return (
    <>
      <PageHeader
        description={
          row
            ? `${row.shifts} shift${row.shifts === 1 ? '' : 's'} · ${hoursLabel(row.regularSeconds)} regular · ${hoursLabel(row.overtimeSeconds)} overtime${sheet.canSeePay && row.grossMinor !== null ? ` · ${formatMinor(row.grossMinor)} gross estimate` : ''}`
            : 'No time in this period.'
        }
        actions={
          <>
            {pill && row ? <StatusPill tone={pill.tone}>{pill.label(row)}</StatusPill> : null}
            <Button asChild variant="outline">
              <Link to={`/timesheets${query}`}>
                <ArrowLeft aria-hidden /> All timesheets
              </Link>
            </Button>
          </>
        }
      />
      <StaffTabs />
      <ResultNotes
        keys={sheet.entries.flatMap((e) => [`close-${e.entryId}`, `correct-${e.entryId}`])}
      />
      <Table aria-label="Shifts">
        <TableHeader>
          <TableRow>
            <TableHead>Day</TableHead>
            <TableHead>Job role</TableHead>
            <TableHead>Clocked</TableHead>
            <TableHead className="text-right">Breaks</TableHead>
            <TableHead className="text-right">Worked</TableHead>
            <TableHead className="text-right">Overtime</TableHead>
            {sheet.canSeePay ? <TableHead className="text-right">Gross estimate</TableHead> : null}
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {sheet.entries.length === 0 ? (
            <TableRow>
              <TableCell colSpan={8} className="text-center text-muted-foreground">
                No shifts in this period.
              </TableCell>
            </TableRow>
          ) : null}
          {sheet.entries.map((e) => {
            const waiting = e.changes.some((c) => c.status === 'pending');
            return (
              <TableRow key={e.entryId} className="align-top">
                <TableCell className="whitespace-nowrap">{dayLabel(e.tradingDay)}</TableCell>
                <TableCell>{e.jobRoleName ?? 'No job role'}</TableCell>
                <TableCell>
                  <div className="whitespace-nowrap tabular-nums">
                    {spanLabel(e, sheet.timezone)}
                    {e.source === 'relay' ? (
                      <span className="ml-0.5 text-muted-foreground">· Relay</span>
                    ) : null}
                  </div>
                  {e.checks.map((c) => (
                    <StatusPill key={c} tone="warning" className="mr-0.5 mt-0.5">
                      {c}
                    </StatusPill>
                  ))}
                  {e.changes.length ? (
                    <div className="mt-0.5">
                      <ChangeHistory changes={e.changes} timezone={sheet.timezone} />
                    </div>
                  ) : null}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {durationLabel(e.breakSeconds)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {hoursLabel(e.workedSeconds)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {hoursLabel(e.overtimeSeconds)}
                </TableCell>
                {sheet.canSeePay ? (
                  <TableCell className="text-right tabular-nums">
                    {e.grossMinor === null ? '—' : formatMinor(e.grossMinor)}
                  </TableCell>
                ) : null}
                <TableCell className="text-right">
                  {canEdit && !e.locked && !waiting ? (
                    e.clockedOutAt ? (
                      <CorrectEntry entry={e} timezone={sheet.timezone} jobRoles={sheet.jobRoles} />
                    ) : (
                      <CloseEntry entry={e} timezone={sheet.timezone} />
                    )
                  ) : e.locked ? (
                    <span className="text-body-sm text-muted-foreground">Locked</span>
                  ) : null}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </>
  );
}

/** The latest edit's outcome (dialogs close on success, so their message shows here). */
function ResultNotes({ keys }: { keys: string[] }) {
  return (
    <>
      {keys.map((k) => (
        <ResultNote key={k} fetcherKey={k} />
      ))}
    </>
  );
}

function ResultNote({ fetcherKey }: { fetcherKey: string }) {
  const fetcher = useFetcher<typeof action>({ key: fetcherKey });
  if (!fetcher.data?.ok || !fetcher.data.message) return null;
  return (
    <p role="status" className="rounded-md bg-success-soft px-1.5 py-1 text-sm text-success">
      {fetcher.data.message}
    </p>
  );
}
