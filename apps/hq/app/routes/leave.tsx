import {
  hoursLabel,
  LEAVE_KIND_LABEL,
  type LeavePage,
  type LeavePolicy,
  type LeaveRequest,
} from '@tably/domain';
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
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { AlertTriangle, Plus } from 'lucide-react';
import { useState } from 'react';
import { useFetcher } from 'react-router';
import {
  Field,
  FormError,
  PageHeader,
  StaffTabs,
  TextField,
  fail,
  useDialogState,
  type ActionResult,
} from '../components/bits';
import { api, apiOrThrow } from '../lib/api.server';
import { timesheetVenue } from '../lib/timesheets.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/leave';
import type { loader as previewLoader } from './leave-preview';

export const meta: Route.MetaFunction = () => [{ title: 'Leave · Tably HQ' }];

export const handle: PageHandle = { section: 'Staff', title: 'Leave' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const venue = await timesheetVenue(request, context);
  return { leave: await apiOrThrow<LeavePage>(context, `/locations/${venue.id}/leave`) };
}

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();
/** Hours as typed ("7.5") in whole seconds; NaN when it is not a number. */
const secondsOf = (hours: string) => (hours === '' ? NaN : Math.round(Number(hours) * 3600));
const optionalSeconds = (hours: string) => (hours === '' ? null : secondsOf(hours));

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const venue = await timesheetVenue(request, context);
  let result;
  switch (text(form, 'intent')) {
    case 'request': {
      const seconds = secondsOf(text(form, 'hours'));
      if (!Number.isFinite(seconds) || seconds <= 0) return fail('Type the hours it takes');
      result = await api(context, `/locations/${venue.id}/leave-requests`, {
        method: 'POST',
        body: {
          membershipId: text(form, 'membershipId'),
          policyId: text(form, 'policyId'),
          startsOn: text(form, 'startsOn'),
          endsOn: text(form, 'endsOn'),
          seconds,
          note: text(form, 'note') || null,
        },
      });
      break;
    }
    case 'approve':
    case 'cancel':
      result = await api(context, `/leave-requests/${text(form, 'id')}/${text(form, 'intent')}`, {
        method: 'POST',
      });
      break;
    case 'reject':
      result = await api(context, `/leave-requests/${text(form, 'id')}/reject`, {
        method: 'POST',
        body: { reason: text(form, 'reason') },
      });
      break;
    case 'policy': {
      const per30 = Number(text(form, 'accrual') || '0');
      const values = [
        secondsOf(text(form, 'grant') || '0'),
        optionalSeconds(text(form, 'cap')),
        optionalSeconds(text(form, 'carry')),
      ];
      if (!Number.isFinite(per30) || values.some((v) => v !== null && !Number.isFinite(v)))
        return fail('Type hours as numbers');
      result = await api(context, `/leave-policies/${text(form, 'id')}`, {
        method: 'PUT',
        body: {
          name: text(form, 'name'),
          kind: text(form, 'kind'),
          trackedBy: text(form, 'trackedBy'),
          accrualPpm: Math.round((per30 / 30) * 1_000_000),
          yearlyGrantSeconds: values[0],
          capSeconds: values[1],
          carryOverSeconds: values[2],
          isActive: form.get('isActive') === 'on',
        },
      });
      break;
    }
    case 'adjust': {
      const seconds = secondsOf(text(form, 'hours'));
      if (!Number.isFinite(seconds)) return fail('Type the hours');
      result = await api(context, `/businesses/${venue.businessId}/leave-adjustments`, {
        method: 'POST',
        body: {
          membershipId: text(form, 'membershipId'),
          policyId: text(form, 'policyId'),
          kind: text(form, 'kind'),
          day: text(form, 'day'),
          seconds,
          reason: text(form, 'reason'),
        },
      });
      break;
    }
    default:
      return fail('Unknown action');
  }
  return result.ok ? { ok: true } : fail(result.error?.message ?? 'Something went wrong');
}

const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const short = (day: string) => DAY.format(new Date(`${day}T00:00:00Z`));
const span = (r: { startsOn: string; endsOn: string }) =>
  r.startsOn === r.endsOn ? short(r.startsOn) : `${short(r.startsOn)} – ${short(r.endsOn)}`;
const hours = (seconds: number | null) => (seconds === null ? '—' : `${hoursLabel(seconds)} h`);
const days = (list: string[]) =>
  list.length <= 1
    ? list.map(short).join('')
    : `${list.slice(0, -1).map(short).join(', ')} and ${short(list.at(-1)!)}`;

/** What the balance reads in the dialog's type list: "Paid time off · 40.00 h left". */
function policyLabel(policy: LeavePolicy, available: number | null | undefined) {
  if (policy.trackedBy === 'none') return policy.name;
  return available === null || available === undefined
    ? policy.name
    : `${policy.name} · ${hoursLabel(available)} h left`;
}

function RequestLeave({ leave }: { leave: LeavePage }) {
  const fetcher = useFetcher<typeof action>({ key: 'request-leave' });
  const preview = useFetcher<typeof previewLoader>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const self = leave.people.find((p) => p.isYou);
  const people = leave.canRequestForOthers ? leave.people : self ? [self] : [];
  const policies = leave.policies.filter((p) => p.isActive);
  const [form, setForm] = useState({
    membershipId: self?.membershipId ?? people[0]?.membershipId ?? '',
    policyId: policies[0]?.id ?? '',
    startsOn: leave.today,
    endsOn: leave.today,
  });
  /** Hours typed by hand; until then the dialog suggests what the rota shifts add up to. */
  const [typed, setTyped] = useState<string | null>(null);
  const change = (patch: Partial<typeof form>) => {
    const next = { ...form, ...patch };
    setForm(next);
    if (next.membershipId && next.startsOn && next.endsOn && next.endsOn >= next.startsOn)
      void preview.load(`/leave/preview?${new URLSearchParams(next).toString()}`);
  };
  const person = people.find((p) => p.membershipId === form.membershipId);
  const shown = preview.data?.preview ?? null;
  const suggested = shown && shown.suggestedSeconds > 0 ? hoursLabel(shown.suggestedSeconds) : '';
  const shiftDays = shown?.shifts.map((s) => s.tradingDay) ?? [];
  if (!people.length || !policies.length) return null;
  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) change({});
      }}
    >
      <ModalTrigger asChild>
        <Button>
          <Plus aria-hidden /> Request leave
        </Button>
      </ModalTrigger>
      <ModalContent
        title="Request leave"
        description={`For ${person?.name ?? 'someone'} · ${leave.locationName}`}
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="request" />
          {people.length > 1 ? (
            <Field label="Staff" htmlFor="leave-person">
              <Select
                name="membershipId"
                value={form.membershipId}
                onValueChange={(membershipId) => change({ membershipId })}
              >
                <SelectTrigger id="leave-person">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {people.map((p) => (
                    <SelectItem key={p.membershipId} value={p.membershipId}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          ) : (
            <input type="hidden" name="membershipId" value={form.membershipId} />
          )}
          <Field label="Type" htmlFor="leave-type">
            <Select
              name="policyId"
              value={form.policyId}
              onValueChange={(policyId) => change({ policyId })}
            >
              <SelectTrigger id="leave-type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {policies.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {policyLabel(
                      p,
                      person?.balances.find((b) => b.policyId === p.id)?.availableSeconds,
                    )}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <TextField
              id="leave-from"
              name="startsOn"
              type="date"
              label="From"
              required
              value={form.startsOn}
              onChange={(e) =>
                change({
                  startsOn: e.target.value,
                  endsOn: form.endsOn < e.target.value ? e.target.value : form.endsOn,
                })
              }
            />
            <TextField
              id="leave-to"
              name="endsOn"
              type="date"
              label="To"
              required
              min={form.startsOn}
              value={form.endsOn}
              onChange={(e) => change({ endsOn: e.target.value })}
            />
          </div>
          <TextField
            id="leave-hours"
            name="hours"
            label="Hours"
            inputMode="decimal"
            required
            value={typed ?? suggested}
            onChange={(e) => setTyped(e.target.value)}
            hint={
              shown && shown.shifts.length
                ? `${shown.shifts.length} rota shift${shown.shifts.length === 1 ? '' : 's'}, ${hoursLabel(shown.suggestedSeconds)} hours in all. Change it for part days.`
                : 'No rota shifts on those days: type the hours the leave takes.'
            }
          />
          <TextField id="leave-note" name="note" label="Note (optional)" maxLength={300} />
          {shiftDays.length ? (
            <p
              role="note"
              className="flex gap-1 rounded-md bg-warning-soft px-1.5 py-1 text-sm text-warning"
            >
              <AlertTriangle aria-hidden className="mt-0.5 size-2 shrink-0" />
              {person?.name ?? 'They'} {person?.isYou ? '(you) ' : ''}
              {`is on the rota on ${days(shiftDays)}. Approving takes them off ${shiftDays.length === 1 ? 'that shift; it becomes an open shift' : 'those shifts; they become open shifts'}.`}
            </p>
          ) : null}
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button variant="outline" type="button">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={fetcher.state !== 'idle'}>
              Send request
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

function RejectLeave({ request }: { request: LeaveRequest }) {
  const fetcher = useFetcher<typeof action>({ key: `reject-leave-${request.id}` });
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline">Reject</Button>
      </ModalTrigger>
      <ModalContent
        title="Reject this leave"
        description={`${request.personName}, ${span(request)}. Say why.`}
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="reject" />
          <input type="hidden" name="id" value={request.id} />
          <TextField
            id={`reject-leave-${request.id}`}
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
              Reject leave
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

function Waiting({ leave }: { leave: LeavePage }) {
  const decide = useFetcher<typeof action>({ key: 'decide-leave' });
  const cancel = useFetcher<typeof action>({ key: 'cancel-leave' });
  return (
    <section
      aria-label="Waiting for approval"
      className="overflow-hidden rounded-lg border bg-surface"
    >
      <h2 className="px-2.5 py-1.5 text-title-sm font-semibold">Waiting for approval</h2>
      <FormError message={decide.data && !decide.data.ok ? decide.data.error : null} />
      <FormError message={cancel.data && !cancel.data.ok ? cancel.data.error : null} />
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Staff</TableHead>
            <TableHead>Type</TableHead>
            <TableHead>When</TableHead>
            <TableHead className="text-right">Hours</TableHead>
            <TableHead className="text-right">Balance after</TableHead>
            <TableHead>Clashes</TableHead>
            <TableHead>
              <span className="sr-only">Decide</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {leave.pending.length === 0 ? (
            <TableRow>
              <TableCell colSpan={7} className="text-center text-muted-foreground">
                No leave waiting.
              </TableCell>
            </TableRow>
          ) : null}
          {leave.pending.map((r) => {
            const own = r.isYou && !leave.canApproveOwn;
            return (
              <TableRow key={r.id}>
                <TableCell>
                  <span className="flex items-center gap-1 font-medium">
                    <Avatar name={r.personName} size="sm" />
                    {r.personName}
                  </span>
                </TableCell>
                <TableCell>{r.policyName}</TableCell>
                <TableCell>
                  {span(r)}
                  {r.note ? (
                    <span className="block text-body-sm text-muted-foreground">{r.note}</span>
                  ) : null}
                </TableCell>
                <TableCell className="text-right tabular-nums">{hours(r.seconds)}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {r.trackedBy === 'provider' ? 'From Gusto' : hours(r.balanceAfterSeconds)}
                </TableCell>
                <TableCell>
                  {r.clashes ? (
                    <span className="flex items-center gap-0.5">
                      <AlertTriangle aria-hidden className="size-2 text-warning" /> {r.clashes} rota
                      shift{r.clashes === 1 ? '' : 's'}
                    </span>
                  ) : (
                    '–'
                  )}
                </TableCell>
                <TableCell>
                  <div className="flex justify-end gap-1">
                    {own ? (
                      <span className="text-body-sm text-muted-foreground">
                        Your own leave: another approver decides
                      </span>
                    ) : leave.canApprove ? (
                      <>
                        <RejectLeave request={r} />
                        <decide.Form method="post">
                          <input type="hidden" name="intent" value="approve" />
                          <input type="hidden" name="id" value={r.id} />
                          <Button
                            type="submit"
                            aria-label={`Approve ${r.personName}'s leave`}
                            disabled={decide.state !== 'idle'}
                          >
                            Approve
                          </Button>
                        </decide.Form>
                      </>
                    ) : null}
                    {r.isYou ? (
                      <cancel.Form method="post">
                        <input type="hidden" name="intent" value="cancel" />
                        <input type="hidden" name="id" value={r.id} />
                        <Button type="submit" variant="outline" disabled={cancel.state !== 'idle'}>
                          Withdraw
                        </Button>
                      </cancel.Form>
                    ) : null}
                  </div>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </section>
  );
}

function Upcoming({ leave }: { leave: LeavePage }) {
  const cancel = useFetcher<typeof action>({ key: 'cancel-upcoming' });
  if (!leave.upcoming.length) return null;
  return (
    <section aria-label="Approved leave" className="overflow-hidden rounded-lg border bg-surface">
      <h2 className="px-2.5 py-1.5 text-title-sm font-semibold">Approved leave</h2>
      <FormError message={cancel.data && !cancel.data.ok ? cancel.data.error : null} />
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Staff</TableHead>
            <TableHead>Type</TableHead>
            <TableHead>When</TableHead>
            <TableHead className="text-right">Hours</TableHead>
            <TableHead>Approved by</TableHead>
            <TableHead>
              <span className="sr-only">Cancel</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {leave.upcoming.map((r) => (
            <TableRow key={r.id}>
              <TableCell className="font-medium">{r.personName}</TableCell>
              <TableCell>{r.policyName}</TableCell>
              <TableCell>{span(r)}</TableCell>
              <TableCell className="text-right tabular-nums">{hours(r.seconds)}</TableCell>
              <TableCell>
                {r.decidedByName}
                {r.selfApproved ? (
                  <StatusPill tone="warning" className="ml-1">
                    Self-approved (owner)
                  </StatusPill>
                ) : null}
              </TableCell>
              <TableCell className="text-right">
                {leave.canApprove || r.isYou ? (
                  <cancel.Form method="post">
                    <input type="hidden" name="intent" value="cancel" />
                    <input type="hidden" name="id" value={r.id} />
                    <Button
                      type="submit"
                      variant="outline"
                      aria-label={`Cancel ${r.personName}'s leave`}
                      disabled={cancel.state !== 'idle'}
                    >
                      Cancel leave
                    </Button>
                  </cancel.Form>
                ) : null}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}

function Balances({ leave }: { leave: LeavePage }) {
  const kept = leave.policies.filter((p) => p.trackedBy !== 'none' && p.isActive);
  return (
    <section aria-label="Balances" className="overflow-hidden rounded-lg border bg-surface">
      <h2 className="px-2.5 py-1.5 text-title-sm font-semibold">Balances</h2>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Staff</TableHead>
            {kept
              .filter((p) => p.trackedBy === 'tably')
              .map((p) => (
                <TableHead key={p.id} className="text-right">
                  {p.name} left
                </TableHead>
              ))}
            <TableHead className="text-right">Taken this year</TableHead>
            {kept
              .filter((p) => p.trackedBy === 'provider')
              .map((p) => (
                <TableHead key={p.id} className="text-right">
                  {LEAVE_KIND_LABEL[p.kind]} (from Gusto)
                </TableHead>
              ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {leave.people.map((person) => {
            const balance = (id: string) => person.balances.find((b) => b.policyId === id);
            const taken = person.balances.reduce((sum, b) => sum + b.takenSeconds, 0);
            return (
              <TableRow key={person.membershipId}>
                <TableCell>
                  <span className="flex items-center gap-1 font-medium">
                    <Avatar name={person.name} size="sm" />
                    {person.name}
                  </span>
                </TableCell>
                {kept
                  .filter((p) => p.trackedBy === 'tably')
                  .map((p) => (
                    <TableCell key={p.id} className="text-right tabular-nums">
                      {hours(balance(p.id)?.availableSeconds ?? null)}
                    </TableCell>
                  ))}
                <TableCell className="text-right tabular-nums">{hours(taken)}</TableCell>
                {kept
                  .filter((p) => p.trackedBy === 'provider')
                  .map((p) => {
                    const b = balance(p.id);
                    return (
                      <TableCell key={p.id} className="text-right tabular-nums">
                        {b?.availableSeconds === null || b?.availableSeconds === undefined ? (
                          <span className="text-muted-foreground">Not reported</span>
                        ) : (
                          <span
                            title={b.reportedOn ? `Reported ${short(b.reportedOn)}` : undefined}
                          >
                            {hours(b.availableSeconds)}
                          </span>
                        )}
                      </TableCell>
                    );
                  })}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </section>
  );
}

function EditPolicy({ policy }: { policy: LeavePolicy }) {
  const fetcher = useFetcher<typeof action>({ key: `policy-${policy.id}` });
  const [open, setOpen] = useDialogState(fetcher.data);
  const h = (s: number | null) => (s === null ? '' : hoursLabel(s));
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline" aria-label={`Edit ${policy.name}`}>
          Edit
        </Button>
      </ModalTrigger>
      <ModalContent
        title={`Edit ${policy.name}`}
        description="Changes count from the start of the year: balances are worked out again."
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="policy" />
          <input type="hidden" name="id" value={policy.id} />
          <input type="hidden" name="kind" value={policy.kind} />
          <input type="hidden" name="trackedBy" value={policy.trackedBy} />
          <TextField
            id={`p-name-${policy.id}`}
            name="name"
            label="Name"
            defaultValue={policy.name}
          />
          {policy.trackedBy === 'tably' ? (
            <>
              <div className="grid grid-cols-2 gap-2">
                <TextField
                  id={`p-accrual-${policy.id}`}
                  name="accrual"
                  label="Hours earned per 30 worked"
                  inputMode="decimal"
                  defaultValue={((policy.accrualPpm * 30) / 1_000_000).toFixed(2)}
                />
                <TextField
                  id={`p-grant-${policy.id}`}
                  name="grant"
                  label="Hours given each year"
                  inputMode="decimal"
                  defaultValue={h(policy.yearlyGrantSeconds)}
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <TextField
                  id={`p-cap-${policy.id}`}
                  name="cap"
                  label="Most hours held"
                  hint="Blank: no limit"
                  inputMode="decimal"
                  defaultValue={h(policy.capSeconds)}
                />
                <TextField
                  id={`p-carry-${policy.id}`}
                  name="carry"
                  label="Most hours carried into a new year"
                  hint="Blank: all of it"
                  inputMode="decimal"
                  defaultValue={h(policy.carryOverSeconds)}
                />
              </div>
            </>
          ) : null}
          <label className="flex items-center gap-1 text-sm">
            <input type="checkbox" name="isActive" defaultChecked={policy.isActive} /> In use
          </label>
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button variant="outline" type="button">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={fetcher.state !== 'idle'}>
              Save policy
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

function AdjustBalance({ leave }: { leave: LeavePage }) {
  const fetcher = useFetcher<typeof action>({ key: 'adjust-leave' });
  const [open, setOpen] = useDialogState(fetcher.data);
  const kept = leave.policies.filter((p) => p.trackedBy !== 'none');
  const [policyId, setPolicyId] = useState(kept[0]?.id ?? '');
  const policy = kept.find((p) => p.id === policyId);
  if (!kept.length || !leave.people.length) return null;
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline">Adjust a balance</Button>
      </ModalTrigger>
      <ModalContent
        title="Adjust a balance"
        description="Add or take hours from a Tably-kept balance, or record the balance the payroll provider reports."
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="adjust" />
          <input
            type="hidden"
            name="kind"
            value={policy?.trackedBy === 'provider' ? 'reported' : 'adjust'}
          />
          <Field label="Staff" htmlFor="adjust-person">
            <Select name="membershipId" defaultValue={leave.people[0]?.membershipId}>
              <SelectTrigger id="adjust-person">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {leave.people.map((p) => (
                  <SelectItem key={p.membershipId} value={p.membershipId}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Type" htmlFor="adjust-type">
            <Select name="policyId" value={policyId} onValueChange={setPolicyId}>
              <SelectTrigger id="adjust-type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {kept.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <TextField
              id="adjust-hours"
              name="hours"
              inputMode="decimal"
              required
              label={
                policy?.trackedBy === 'provider' ? 'Balance reported (hours)' : 'Hours (−8 takes 8)'
              }
            />
            <TextField
              id="adjust-day"
              name="day"
              type="date"
              required
              label={policy?.trackedBy === 'provider' ? 'Reported on' : 'From'}
              defaultValue={leave.today}
            />
          </div>
          <TextField id="adjust-reason" name="reason" label="Reason" required minLength={3} />
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button variant="outline" type="button">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={fetcher.state !== 'idle'}>
              Save
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

function Policies({ leave }: { leave: LeavePage }) {
  return (
    <section aria-label="Leave policies" className="overflow-hidden rounded-lg border bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-1 px-2.5 py-1.5">
        <h2 className="text-title-sm font-semibold">Leave policies</h2>
        <AdjustBalance leave={leave} />
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Policy</TableHead>
            <TableHead>Balance kept by</TableHead>
            <TableHead>Earned</TableHead>
            <TableHead className="text-right">Most held</TableHead>
            <TableHead className="text-right">Carried over</TableHead>
            <TableHead>
              <span className="sr-only">Edit</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {leave.policies.map((p) => (
            <TableRow key={p.id}>
              <TableCell className="font-medium">
                {p.name}
                {p.isActive ? null : (
                  <StatusPill tone="neutral" className="ml-1">
                    Not in use
                  </StatusPill>
                )}
              </TableCell>
              <TableCell>
                {p.trackedBy === 'tably'
                  ? 'Tably'
                  : p.trackedBy === 'provider'
                    ? 'Payroll provider (Gusto)'
                    : 'No balance'}
              </TableCell>
              <TableCell>
                {p.trackedBy !== 'tably'
                  ? '—'
                  : [
                      p.accrualPpm
                        ? `${((p.accrualPpm * 30) / 1_000_000).toFixed(2)} h per 30 h worked`
                        : null,
                      p.yearlyGrantSeconds ? `${hours(p.yearlyGrantSeconds)} a year` : null,
                    ]
                      .filter(Boolean)
                      .join(' + ') || 'Nothing'}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {p.trackedBy === 'tably'
                  ? p.capSeconds === null
                    ? 'No limit'
                    : hours(p.capSeconds)
                  : '—'}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {p.trackedBy === 'tably'
                  ? p.carryOverSeconds === null
                    ? 'All'
                    : hours(p.carryOverSeconds)
                  : '—'}
              </TableCell>
              <TableCell className="text-right">
                <EditPolicy policy={p} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}

export default function LeavePageRoute({ loaderData }: Route.ComponentProps) {
  const { leave } = loaderData;
  return (
    <>
      <PageHeader
        description={`Time off at ${leave.locationName}.`}
        actions={<RequestLeave key={leave.locationId} leave={leave} />}
      />
      <StaffTabs />
      <Waiting leave={leave} />
      <Upcoming leave={leave} />
      <Balances leave={leave} />
      {leave.canManagePolicies ? <Policies leave={leave} /> : null}
      <p className="text-body-sm text-muted-foreground">
        Paid time off follows the policy you set: Tably keeps its balance. Sick leave the law
        requires is kept by the payroll provider and shown as it last reported it. Approving leave
        turns the person&apos;s rota shifts on those days into open shifts. Nobody approves their
        own leave; an owner may, and it shows as self-approved.
      </p>
    </>
  );
}
