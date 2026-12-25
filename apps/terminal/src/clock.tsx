import {
  durationLabel,
  rotaHours,
  type ClockState,
  type MyShift,
  type TimeEntryView,
} from '@tably/domain';
import { Button, Card, cn, StatusPill } from '@tably/ui';
import { ArrowLeft, CalendarDays, Clock, Coffee } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { ApiError } from './api';
import { clockOps, useQueue } from './offline';
import { TopBar, type Staff } from './shell';

const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

const clock24 = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
const span = (s: MyShift) => `${clock24(s.startsAt)} – ${clock24(s.endsAt)}`;
const dayName = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', {
    weekday: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
const shiftSeconds = (s: MyShift) =>
  Math.max(0, (Date.parse(s.endsAt) - Date.parse(s.startsAt)) / 1000 - s.breakMinutes * 60);

/** Worked so far, counted on from the last answer while the person is clocked in and not on a break. */
function useLiveSeconds(entry: TimeEntryView | null, at: number) {
  const [now, setNow] = useState(at);
  useEffect(() => {
    if (!entry || entry.clockedOutAt) return;
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, [entry]);
  if (!entry) return 0;
  const running = !entry.clockedOutAt && !entry.onBreakSince;
  return entry.workedSeconds + (running ? Math.max(0, Math.floor((now - at) / 1000)) : 0);
}

/**
 * Clock in and out (phase 6 slice 2, design `terminal-clock`): choose one of your job roles, clock in, take breaks, clock
 * out. The terminal never shows pay.
 */
export function ClockScreen({
  me,
  onLeave,
  onDone,
}: {
  me: Staff;
  onLeave: () => void;
  onDone: () => void;
}) {
  const [state, setState] = useState<ClockState | null>(null);
  const [at, setAt] = useState(() => Date.now());
  const [role, setRole] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const take = useCallback((s: ClockState) => {
    setState(s);
    setAt(Date.now());
    setRole((r) => r ?? s.jobRoles[0]?.id ?? null);
  }, []);

  useEffect(() => {
    let live = true;
    clockOps
      .state(me)
      .then((s) => live && take(s))
      .catch(
        (e: unknown) => live && setError(e instanceof ApiError ? e.message : 'Could not load'),
      );
    return () => {
      live = false;
    };
  }, [me, take]);

  const run = async (step: () => Promise<ClockState>) => {
    setBusy(true);
    setError(null);
    try {
      take(await step());
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  const queue = useQueue();
  const waiting = queue.orderIds.includes(`clock:${me.membershipId}`);
  const open = state?.open ?? null;
  const worked = useLiveSeconds(open, at);
  const first = me.displayName.split(' ')[0];
  const week = state?.week ?? [];
  const todays = week.filter((s) => s.tradingDay === state?.tradingDay);

  return (
    <>
      <TopBar>
        <Button variant="ghost" size="lg" onClick={onDone}>
          <ArrowLeft aria-hidden /> Floor
        </Button>
      </TopBar>
      <main className="grid min-h-0 flex-1 gap-2.5 overflow-auto p-2.5 lg:grid-cols-2">
        <Card className="flex flex-col gap-2 p-3">
          <h1 className="flex items-center gap-1 text-title font-semibold">
            <Clock aria-hidden className="size-3 text-primary" />
            {!state
              ? 'Loading…'
              : !open
                ? `${first}, you are not clocked in`
                : open.onBreakSince
                  ? `On a break since ${timeOf(open.onBreakSince)}`
                  : `Clocked in since ${timeOf(open.clockedInAt)}`}
          </h1>
          {waiting ? (
            <p role="status" className="rounded-md bg-info-soft px-1.5 py-1 text-foreground">
              Saved on this tablet. It goes to the Relay, with the time you did it, when the Relay
              is back.
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="rounded-md bg-danger-soft px-1.5 py-1 text-danger">
              {error}
            </p>
          ) : null}
          {state && !open && todays.length ? (
            <p className="text-body-lg text-muted-foreground">
              Today on the rota:{' '}
              {todays.map((s, i) => (
                <span key={s.id} className="font-semibold text-foreground">
                  {i ? ', ' : ''}
                  {span(s)}
                  {s.jobRoleName ? ` · ${s.jobRoleName}` : ''}
                </span>
              ))}
            </p>
          ) : null}
          {state && !open ? (
            <>
              {state.jobRoles.length > 0 ? (
                <>
                  <p className="text-body-lg font-medium">Clock in as</p>
                  <div className="grid grid-cols-2 gap-1" role="radiogroup" aria-label="Job role">
                    {state.jobRoles.map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        role="radio"
                        aria-checked={role === r.id}
                        onClick={() => setRole(r.id)}
                        className={cn(
                          'h-7 rounded-lg border text-title-sm font-medium transition-colors',
                          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                          role === r.id
                            ? 'border-primary bg-primary-soft text-primary'
                            : 'bg-surface hover:bg-muted',
                        )}
                      >
                        {r.name}
                      </button>
                    ))}
                  </div>
                </>
              ) : (
                <p className="text-body-lg text-muted-foreground">
                  You have no job role yet: you can clock in, and a manager adds the role in HQ.
                </p>
              )}
              <Button
                size="lg"
                disabled={busy || (state.jobRoles.length > 0 && !role)}
                onClick={() => run(() => clockOps.clockIn(me, state.jobRoles.length ? role : null))}
              >
                <Clock aria-hidden /> Clock in at {timeOf(new Date().toISOString())}
              </Button>
            </>
          ) : null}
          {open ? (
            <>
              <dl className="grid grid-cols-2 gap-1 text-body-lg">
                <dt className="text-muted-foreground">As</dt>
                <dd className="font-medium">{open.jobRoleName ?? 'No job role'}</dd>
                <dt className="text-muted-foreground">Worked</dt>
                <dd className="font-medium tabular-nums">{durationLabel(worked)}</dd>
                <dt className="text-muted-foreground">Breaks</dt>
                <dd className="tabular-nums">{durationLabel(open.breakSeconds)}</dd>
              </dl>
              <div className="grid grid-cols-2 gap-1">
                {open.onBreakSince ? (
                  <Button
                    size="lg"
                    disabled={busy}
                    onClick={() => run(() => clockOps.breakEnd(me))}
                  >
                    <Coffee aria-hidden /> End break
                  </Button>
                ) : (
                  <Button
                    size="lg"
                    variant="outline"
                    disabled={busy}
                    onClick={() => run(() => clockOps.breakStart(me))}
                  >
                    <Coffee aria-hidden /> Start break
                  </Button>
                )}
                <Button
                  size="lg"
                  variant="destructive"
                  disabled={busy}
                  onClick={() => run(() => clockOps.clockOut(me))}
                >
                  Clock out
                </Button>
              </div>
            </>
          ) : null}
        </Card>
        <Card className="flex flex-col gap-1.5 p-3">
          <h2 className="text-title-sm font-semibold">My week</h2>
          {state && week.length === 0 ? (
            <p className="text-body-lg text-muted-foreground">
              No shifts published for you this week.
            </p>
          ) : null}
          <ul aria-label="My week" className="grid">
            {week.map((s) => (
              <li
                key={s.id}
                className="grid grid-cols-[5rem_1fr_auto] items-center gap-1 border-b py-1 text-body-lg last:border-0"
              >
                <span className="font-semibold">{dayName(s.tradingDay)}</span>
                <span className="tabular-nums">{span(s)}</span>
                <span className="flex items-center gap-1 text-muted-foreground">
                  {s.jobRoleName}
                  {s.tradingDay === state?.tradingDay ? (
                    <StatusPill tone="info">Today</StatusPill>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
          {week.length ? (
            <p className="text-body text-muted-foreground">
              {rotaHours(week.reduce((n, s) => n + shiftSeconds(s), 0))} hours planned. Ask your
              manager to change a shift.
            </p>
          ) : null}
          <Button size="lg" variant="outline" onClick={onLeave}>
            <CalendarDays aria-hidden /> Ask for leave
          </Button>
          <h2 className="mt-1 text-title-sm font-semibold">Today</h2>
          {state && state.today.length === 0 ? (
            <p className="text-body-lg text-muted-foreground">Nothing clocked today yet.</p>
          ) : null}
          <ul aria-label="Today" className="grid">
            {state?.today.map((e) => (
              <li
                key={e.entryId}
                className="flex items-center justify-between border-b py-1 text-body-lg last:border-0"
              >
                <span className="tabular-nums">
                  {timeOf(e.clockedInAt)} – {e.clockedOutAt ? timeOf(e.clockedOutAt) : 'now'}
                </span>
                <span className="text-muted-foreground">{e.jobRoleName ?? 'No job role'}</span>
                <span className="font-medium tabular-nums">
                  {durationLabel(e.entryId === open?.entryId ? worked : e.workedSeconds)}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-auto text-body text-muted-foreground">
            Your manager sees your hours on the timesheet. Ask them to fix a missed clock out.
          </p>
        </Card>
      </main>
    </>
  );
}
