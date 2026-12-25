import {
  formatMinor,
  localDateTime,
  ppmPercent,
  rotaHours,
  wallTimeInstant,
  type JobRoleTone,
  type RotaShift,
  type RotaWeek,
} from '@tably/domain';
import {
  Avatar,
  Button,
  cn,
  Modal,
  ModalClose,
  ModalContent,
  ModalFooter,
  StatTile,
} from '@tably/ui';
import { ChevronLeft, ChevronRight, Copy, Plus, Send } from 'lucide-react';
import { useState } from 'react';
import { Link, useFetcher } from 'react-router';
import {
  Field,
  FormError,
  PageHeader,
  StaffTabs,
  TextField,
  fail,
  type ActionResult,
} from '../components/bits';
import { api, apiOrThrow } from '../lib/api.server';
import { timesheetVenue } from '../lib/timesheets.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/rota';

export const meta: Route.MetaFunction = () => [{ title: 'Rota · Tably HQ' }];

const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const short = (day: string) => DAY.format(new Date(`${day}T00:00:00Z`));
const weekday = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', {
    weekday: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });

export const handle: PageHandle = {
  section: 'Staff',
  title: 'Rota',
  titleFrom: (data) => {
    const rota = (data as { rota?: RotaWeek } | undefined)?.rota;
    return rota ? `Rota: ${short(rota.weekStart)} – ${short(rota.weekEnd)}` : null;
  },
};

export async function loader({ request, context }: Route.LoaderArgs) {
  const venue = await timesheetVenue(request, context);
  const week = new URL(request.url).searchParams.get('week');
  const rota = await apiOrThrow<RotaWeek>(context, `/locations/${venue.id}/rota`, {
    query: { week },
  });
  return { rota };
}

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();
const DAY_MS = 86_400_000;
const shifts = (n = 0) => `${n} ${n === 1 ? 'shift' : 'shifts'}`;

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const venue = await timesheetVenue(request, context);
  const intent = text(form, 'intent');
  let result;
  if (intent === 'save') {
    const tz = text(form, 'timezone');
    const day = text(form, 'day');
    const startsAt = wallTimeInstant(`${day}T${text(form, 'start')}`, tz);
    let endsAt = wallTimeInstant(`${day}T${text(form, 'end')}`, tz);
    // An end at or before the start is the next morning (a shift past midnight).
    if (Date.parse(endsAt) <= Date.parse(startsAt)) {
      const next = new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
      endsAt = wallTimeInstant(`${next}T${text(form, 'end')}`, tz);
    }
    const body = {
      membershipId: text(form, 'membershipId') || null,
      jobRoleId: text(form, 'jobRoleId') || null,
      startsAt,
      endsAt,
      breakMinutes: Number(text(form, 'breakMinutes') || 0),
      note: text(form, 'note') || null,
    };
    const id = text(form, 'id');
    result = id
      ? await api(context, `/rota-shifts/${id}`, { method: 'PUT', body })
      : await api(context, `/locations/${venue.id}/rota-shifts`, { method: 'POST', body });
  } else if (intent === 'delete') {
    result = await api(context, `/rota-shifts/${text(form, 'id')}`, { method: 'DELETE' });
  } else if (intent === 'copy' || intent === 'publish') {
    result = await api<{ copied?: number; published?: number }>(
      context,
      `/locations/${venue.id}/rota/${intent}`,
      { method: 'POST', body: { week: text(form, 'week') } },
    );
    if (result.ok)
      return {
        ok: true,
        message:
          intent === 'copy'
            ? `Copied ${shifts(result.data.copied)} from last week. Publish when ready.`
            : result.data.published
              ? `Published ${shifts(result.data.published)}: staff see them on the terminal.`
              : 'Nothing new to publish.',
      };
  } else return fail('Unknown action');
  return result.ok ? { ok: true } : fail(result.error?.message ?? 'Something went wrong');
}

/** A job role's colour on the rota (design tokens only). */
const TONE: Record<JobRoleTone, string> = {
  info: 'bg-info-soft border-info',
  success: 'bg-success-soft border-success',
  warning: 'bg-warning-soft border-warning',
  danger: 'bg-danger-soft border-danger',
  primary: 'bg-primary-soft border-primary',
};

const hm = (iso: string, tz: string) => localDateTime(iso, tz).slice(11);

type Editing = { shift: RotaShift | null; day: string; membershipId: string | null };

function ShiftDialog({
  rota,
  editing,
  onClose,
}: {
  rota: RotaWeek;
  editing: Editing;
  onClose: () => void;
}) {
  const save = useFetcher<typeof action>({ key: 'rota-save' });
  const remove = useFetcher<typeof action>({ key: 'rota-delete' });
  const s = editing.shift;
  const [person, setPerson] = useState(s?.membershipId ?? editing.membershipId ?? '');
  const theirs = rota.people.find((p) => p.membershipId === person)?.jobRoleIds ?? [];
  const roles =
    person && theirs.length ? rota.jobRoles.filter((r) => theirs.includes(r.id)) : rota.jobRoles;
  // Closes itself once the save or the delete went through.
  const [seen, setSeen] = useState([save.data, remove.data]);
  if (seen[0] !== save.data || seen[1] !== remove.data) {
    setSeen([save.data, remove.data]);
    if (save.data?.ok || remove.data?.ok) onClose();
  }
  const error =
    (save.data && !save.data.ok && save.data.error) ||
    (remove.data && !remove.data.ok && remove.data.error);
  const select = 'h-4.5 w-full rounded-md border bg-surface px-1.5 text-body';
  return (
    <Modal open onOpenChange={(o) => !o && onClose()}>
      <ModalContent
        title={s ? 'Change shift' : 'Add shift'}
        description="Staff see it on the terminal once the week is published."
      >
        <save.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="save" />
          <input type="hidden" name="timezone" value={rota.timezone} />
          {s ? <input type="hidden" name="id" value={s.id} /> : null}
          <div className="grid grid-cols-2 gap-2">
            <Field label="Who" htmlFor="shift-person">
              <select
                id="shift-person"
                name="membershipId"
                className={select}
                value={person}
                onChange={(e) => setPerson(e.target.value)}
              >
                <option value="">Open shift (anyone)</option>
                {rota.people.map((p) => (
                  <option key={p.membershipId} value={p.membershipId}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Job role" htmlFor="shift-role">
              <select
                id="shift-role"
                name="jobRoleId"
                className={select}
                defaultValue={s?.jobRoleId ?? roles[0]?.id ?? ''}
                key={person}
              >
                {person ? <option value="">No job role</option> : null}
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <Field label="Day" htmlFor="shift-day">
              <select
                id="shift-day"
                name="day"
                className={select}
                defaultValue={s?.tradingDay ?? editing.day}
              >
                {rota.days.map((d) => (
                  <option key={d} value={d}>
                    {weekday(d)}
                  </option>
                ))}
              </select>
            </Field>
            <TextField
              id="shift-start"
              name="start"
              type="time"
              label="Start"
              defaultValue={s ? hm(s.startsAt, rota.timezone) : '11:00'}
              required
            />
            <TextField
              id="shift-end"
              name="end"
              type="time"
              label="End"
              hint="Before the start: next day"
              defaultValue={s ? hm(s.endsAt, rota.timezone) : '19:00'}
              required
            />
          </div>
          <div className="grid grid-cols-[1fr_2fr] gap-2">
            <TextField
              id="shift-break"
              name="breakMinutes"
              type="number"
              min={0}
              max={240}
              step={5}
              label="Unpaid break (min)"
              defaultValue={s?.breakMinutes ?? 0}
            />
            <TextField
              id="shift-note"
              name="note"
              label="Note (optional)"
              maxLength={200}
              defaultValue={s?.note ?? ''}
            />
          </div>
          <FormError message={error || null} />
          <ModalFooter>
            {s ? (
              <Button
                type="button"
                variant="destructive"
                className="mr-auto"
                disabled={remove.state !== 'idle'}
                onClick={() => remove.submit({ intent: 'delete', id: s.id }, { method: 'post' })}
              >
                Remove shift
              </Button>
            ) : null}
            <ModalClose asChild>
              <Button variant="outline" type="button">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={save.state !== 'idle'}>
              {s ? 'Save shift' : 'Add shift'}
            </Button>
          </ModalFooter>
        </save.Form>
      </ModalContent>
    </Modal>
  );
}

function ShiftChip({
  shift,
  timezone,
  onOpen,
}: {
  shift: RotaShift;
  timezone: string;
  onOpen?: () => void;
}) {
  const label = `${hm(shift.startsAt, timezone)}–${hm(shift.endsAt, timezone)}`;
  const unpublished = !shift.publishedAt || shift.changedSincePublish;
  return (
    <button
      type="button"
      disabled={!onOpen}
      onClick={onOpen}
      aria-label={`${shift.personName ?? 'Open shift'} ${label} ${shift.jobRoleName ?? ''}${unpublished ? ' (not published)' : ''}`}
      className={cn(
        'grid w-full rounded-md border-l-4 px-1 py-0.5 text-left text-body-sm',
        TONE[shift.tone],
        shift.overtimeSeconds > 0 && 'border border-dashed border-warning bg-warning-soft',
        !shift.membershipId && 'border border-dashed',
        onOpen && 'hover:brightness-95',
      )}
    >
      <span className="font-semibold tabular-nums">{label}</span>
      <span className="text-muted-foreground">
        {shift.jobRoleName ?? 'No job role'}
        {!shift.membershipId ? ' · open' : ''}
        {unpublished ? ' · draft' : ''}
      </span>
    </button>
  );
}

export default function RotaPage({ loaderData }: Route.ComponentProps) {
  const { rota } = loaderData;
  const [editing, setEditing] = useState<Editing | null>(null);
  const copy = useFetcher<typeof action>({ key: 'rota-copy' });
  const publish = useFetcher<typeof action>({ key: 'rota-publish' });
  const shiftDay = (day: string, n: number) =>
    new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
  const open = rota.shifts.filter((s) => !s.membershipId);
  const note = [copy.data, publish.data].find((d) => d);
  const cell = (day: string, membershipId: string | null) =>
    rota.shifts.filter((s) => s.tradingDay === day && s.membershipId === membershipId);
  const leaveOn = (day: string, membershipId: string) =>
    rota.leave.filter((l) => l.tradingDay === day && l.membershipId === membershipId);
  const grid = 'grid grid-cols-[minmax(176px,1.4fr)_repeat(7,minmax(96px,1fr))]';
  return (
    <>
      <PageHeader
        description={`Planned shifts at ${rota.locationName}.`}
        actions={
          <>
            <Button asChild variant="outline" size="icon" aria-label="Previous week">
              <Link to={`/rota?week=${shiftDay(rota.weekStart, -7)}`}>
                <ChevronLeft aria-hidden />
              </Link>
            </Button>
            <Button asChild variant="outline" size="icon" aria-label="Next week">
              <Link to={`/rota?week=${shiftDay(rota.weekStart, 7)}`}>
                <ChevronRight aria-hidden />
              </Link>
            </Button>
            {rota.canEdit ? (
              <>
                <copy.Form method="post">
                  <input type="hidden" name="intent" value="copy" />
                  <input type="hidden" name="week" value={rota.weekStart} />
                  <Button
                    type="submit"
                    variant="outline"
                    disabled={rota.shifts.length > 0 || copy.state !== 'idle'}
                  >
                    <Copy aria-hidden /> Copy last week
                  </Button>
                </copy.Form>
                <publish.Form method="post">
                  <input type="hidden" name="intent" value="publish" />
                  <input type="hidden" name="week" value={rota.weekStart} />
                  <Button
                    type="submit"
                    disabled={rota.totals.unpublished === 0 || publish.state !== 'idle'}
                  >
                    <Send aria-hidden /> Publish
                    {rota.totals.unpublished ? ` ${rota.totals.unpublished}` : ''}
                  </Button>
                </publish.Form>
              </>
            ) : null}
          </>
        }
      />
      <StaffTabs />
      {note ? (
        note.ok ? (
          note.message ? (
            <p
              role="status"
              className="rounded-md bg-success-soft px-1.5 py-1 text-sm text-success"
            >
              {note.message}
            </p>
          ) : null
        ) : (
          <FormError message={note.error} />
        )
      ) : null}
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Planned hours"
          value={rotaHours(rota.totals.plannedSeconds)}
          detail={
            rota.totals.nearOvertime
              ? `${rota.totals.nearOvertime} ${rota.totals.nearOvertime === 1 ? 'person' : 'people'} near overtime`
              : 'Nobody near overtime'
          }
        />
        <StatTile
          label="Labour cost"
          value={formatMinor(rota.totals.costMinor)}
          detail={
            rota.totals.unpriced
              ? `${rota.totals.unpriced} shift${rota.totals.unpriced === 1 ? '' : 's'} without a pay rate left out`
              : rota.totals.costBasis === 'pay_rates'
                ? 'Pay rates and overtime, before payroll taxes'
                : 'At job roles’ standard rates, with overtime'
          }
        />
        <StatTile
          label="Forecast sales"
          value={rota.forecast.salesMinor === null ? '—' : formatMinor(rota.forecast.salesMinor)}
          detail={
            rota.forecast.basis === 'last_year'
              ? 'Same week last year'
              : rota.forecast.basis === 'four_weeks'
                ? 'Average of the last four weeks'
                : 'No sales yet to forecast from'
          }
        />
        <StatTile
          label="Labour %"
          value={rota.labourPpm === null ? '—' : ppmPercent(rota.labourPpm)}
          detail={`Target ${ppmPercent(rota.targetPpm)}`}
        />
      </div>
      <div role="table" aria-label="Rota" className="overflow-x-auto rounded-lg border bg-surface">
        <div role="row" className={cn(grid, 'border-b text-body-sm text-muted-foreground')}>
          <div role="columnheader" className="px-2 py-1.5">
            Staff
          </div>
          {rota.days.map((d) => (
            <div role="columnheader" key={d} className="px-1 py-1.5 text-center">
              {weekday(d)}
            </div>
          ))}
        </div>
        {rota.people.length === 0 ? (
          <p className="px-2 py-2 text-muted-foreground">
            Nobody with a job role works here yet: add job roles and rates under Staff.
          </p>
        ) : null}
        {rota.people.map((p) => (
          <div role="row" key={p.membershipId} className={cn(grid, 'border-b')}>
            <div role="rowheader" className="flex items-center gap-1 px-2 py-1">
              <Avatar name={p.name} size="sm" />
              <div className="grid">
                <span className="font-medium">{p.name}</span>
                <span className="text-body-sm text-muted-foreground">
                  {rotaHours(p.plannedSeconds)} h
                  {p.overtimeFrom
                    ? ` · overtime from ${weekday(p.overtimeFrom).split(' ')[0]}`
                    : ''}
                </span>
              </div>
            </div>
            {rota.days.map((d) => (
              <div role="cell" key={d} className="grid content-start gap-0.5 p-0.5">
                {leaveOn(d, p.membershipId).map((l) => (
                  <span
                    key={l.policyName}
                    className={cn(
                      'rounded-md px-1 py-0.5 text-caption font-medium',
                      l.status === 'approved'
                        ? 'bg-info-soft text-info'
                        : 'border border-dashed text-muted-foreground',
                    )}
                  >
                    {l.policyName}
                    {l.status === 'pending' ? ' � asked' : ''}
                  </span>
                ))}
                {cell(d, p.membershipId).map((s) => (
                  <ShiftChip
                    key={s.id}
                    shift={s}
                    timezone={rota.timezone}
                    onOpen={
                      rota.canEdit
                        ? () => setEditing({ shift: s, day: d, membershipId: p.membershipId })
                        : undefined
                    }
                  />
                ))}
                {rota.canEdit ? (
                  <button
                    type="button"
                    aria-label={`Add a shift for ${p.name} on ${weekday(d)}`}
                    onClick={() =>
                      setEditing({ shift: null, day: d, membershipId: p.membershipId })
                    }
                    className="flex h-3 items-center justify-center rounded-md text-muted-foreground opacity-0 hover:bg-muted hover:opacity-100 focus-visible:opacity-100"
                  >
                    <Plus aria-hidden className="size-2" />
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        ))}
        <div role="row" className={grid}>
          <div role="rowheader" className="flex items-center px-2 py-1 text-muted-foreground">
            Open shifts
          </div>
          {rota.days.map((d) => (
            <div role="cell" key={d} className="grid content-start gap-0.5 p-0.5">
              {open
                .filter((s) => s.tradingDay === d)
                .map((s) => (
                  <ShiftChip
                    key={s.id}
                    shift={s}
                    timezone={rota.timezone}
                    onOpen={
                      rota.canEdit
                        ? () => setEditing({ shift: s, day: d, membershipId: null })
                        : undefined
                    }
                  />
                ))}
              {rota.canEdit ? (
                <button
                  type="button"
                  aria-label={`Add an open shift on ${weekday(d)}`}
                  onClick={() => setEditing({ shift: null, day: d, membershipId: null })}
                  className="flex h-3 items-center justify-center rounded-md text-muted-foreground opacity-0 hover:bg-muted hover:opacity-100 focus-visible:opacity-100"
                >
                  <Plus aria-hidden className="size-2" />
                </button>
              ) : null}
            </div>
          ))}
        </div>
      </div>
      {editing ? (
        <ShiftDialog
          key={editing.shift?.id ?? `${editing.day}-${editing.membershipId}`}
          rota={rota}
          editing={editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
      <p className="text-body-sm text-muted-foreground">
        Select a day to add a shift, a shift to change it. Staff see the week on the terminal once
        it is published; a change after that shows as a draft until you publish again. Leave shows
        on the days it covers (a dashed one is still waiting for approval); nobody can be put on the
        rota on a day of approved leave. Costs are totals: each person&apos;s rate is not shown
        here.
      </p>
    </>
  );
}
