import { newId, type MyLeave } from '@tably/domain';
import { Button, Card, cn, Input, StatusPill } from '@tably/ui';
import { ArrowLeft, CalendarDays } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, ApiError } from './api';
import { hoursText, secondsOf } from './leave-hours';
import { TopBar } from './shell';

const dayName = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
const span = (r: { startsOn: string; endsOn: string }) =>
  r.startsOn === r.endsOn ? dayName(r.startsOn) : `${dayName(r.startsOn)} – ${dayName(r.endsOn)}`;

const LOOK = {
  pending: { label: 'Waiting', tone: 'warning' },
  approved: { label: 'Approved', tone: 'success' },
  rejected: { label: 'Rejected', tone: 'danger' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
} as const;

const messageOf = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong');

/**
 * Ask for leave with one's own PIN sign-in. A manager decides in HQ, like leave asked for there; the terminal shows the
 * person only their own. The balances live in the cloud, so on a Relay it needs the internet.
 */
export function LeaveScreen({ onDone }: { onDone: () => void }) {
  const [leave, setLeave] = useState<MyLeave | null>(null);
  const [policyId, setPolicyId] = useState<string | null>(null);
  const [startsOn, setStartsOn] = useState('');
  const [endsOn, setEndsOn] = useState('');
  /** Null: what the rota says. */
  const [typed, setTyped] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [id, setId] = useState(newId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const daysOk = startsOn !== '' && endsOn >= startsOn;
  useEffect(() => {
    let live = true;
    api
      .leave(daysOk ? { startsOn, endsOn } : undefined)
      .then((l) => {
        if (!live) return;
        setLeave(l);
        setPolicyId((p) => p ?? l.policies[0]?.id ?? null);
      })
      .catch((e: unknown) => live && setError(messageOf(e)));
    return () => {
      live = false;
    };
  }, [daysOk, startsOn, endsOn]);

  const rota = daysOk ? (leave?.rota ?? null) : null;
  const hours = typed ?? (rota?.seconds ? hoursText(rota.seconds) : '');
  const seconds = secondsOf(hours);

  const send = async () => {
    if (!policyId || !seconds) return;
    setBusy(true);
    setError(null);
    try {
      setLeave(
        await api.askForLeave({
          id,
          policyId,
          startsOn,
          endsOn,
          seconds,
          note: note.trim() || null,
        }),
      );
      setSent(true);
      setStartsOn('');
      setEndsOn('');
      setTyped(null);
      setNote('');
      setId(newId());
    } catch (e) {
      setError(messageOf(e));
      // Refused, not lost: another try is another request.
      if (e instanceof ApiError && e.status >= 400 && e.status < 500) setId(newId());
    } finally {
      setBusy(false);
    }
  };

  const label = 'text-body-lg font-medium';
  return (
    <>
      <TopBar>
        <Button variant="ghost" size="lg" onClick={onDone}>
          <ArrowLeft aria-hidden /> Clock
        </Button>
      </TopBar>
      <main className="grid min-h-0 flex-1 gap-2.5 overflow-auto p-2.5 lg:grid-cols-2">
        <Card className="flex flex-col gap-2 p-3">
          <h1 className="flex items-center gap-1 text-title font-semibold">
            <CalendarDays aria-hidden className="size-3 text-primary" /> Ask for leave
          </h1>
          {error ? (
            <p role="alert" className="rounded-md bg-danger-soft px-1.5 py-1 text-danger">
              {error}
            </p>
          ) : null}
          {sent ? (
            <p role="status" className="rounded-md bg-success-soft px-1.5 py-1 text-foreground">
              Sent. Your manager decides; look here for the answer.
            </p>
          ) : null}
          {!leave && !error ? <p className="text-body-lg">Loading…</p> : null}
          {leave && leave.policies.length === 0 ? (
            <p className="text-body-lg text-muted-foreground">
              No leave is set up yet. Ask your manager.
            </p>
          ) : null}
          {leave && leave.policies.length > 0 ? (
            <>
              <div className="grid grid-cols-2 gap-1" role="radiogroup" aria-label="Type of leave">
                {leave.policies.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    role="radio"
                    aria-checked={policyId === p.id}
                    onClick={() => setPolicyId(p.id)}
                    className={cn(
                      'flex min-h-7 flex-col items-center justify-center rounded-lg border px-1 py-0.5 text-title-sm font-medium transition-colors',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                      policyId === p.id
                        ? 'border-primary bg-primary-soft text-primary'
                        : 'bg-surface hover:bg-muted',
                    )}
                  >
                    {p.name}
                    <span className="text-body font-normal text-muted-foreground">
                      {p.availableSeconds !== null
                        ? `${hoursText(p.availableSeconds)} hours left`
                        : p.kind === 'unpaid'
                          ? 'Not paid'
                          : 'Balance not known yet'}
                    </span>
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <label className={label}>
                  From
                  <Input
                    type="date"
                    className="mt-0.5 h-7"
                    value={startsOn}
                    onChange={(e) => {
                      const from = e.target.value;
                      setStartsOn(from);
                      if (!endsOn || endsOn < from) setEndsOn(from);
                      setSent(false);
                    }}
                  />
                </label>
                <label className={label}>
                  To
                  <Input
                    type="date"
                    className="mt-0.5 h-7"
                    value={endsOn}
                    min={startsOn || undefined}
                    onChange={(e) => setEndsOn(e.target.value)}
                  />
                </label>
              </div>
              <div>
                <label className={label}>
                  Hours
                  <Input
                    className="mt-0.5 h-7"
                    inputMode="decimal"
                    autoComplete="off"
                    value={hours}
                    onChange={(e) => setTyped(e.target.value)}
                  />
                </label>
                <p className="mt-0.5 text-body text-muted-foreground">
                  {rota?.shifts
                    ? `You have ${rota.shifts} ${rota.shifts === 1 ? 'shift' : 'shifts'} on the rota then. Change it for part of a day.`
                    : 'How many working hours you would miss.'}
                </p>
              </div>
              <label className={label}>
                Note (optional)
                <Input
                  className="mt-0.5 h-7"
                  maxLength={300}
                  autoComplete="off"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </label>
              <Button
                size="lg"
                disabled={busy || !policyId || !daysOk || !seconds}
                onClick={() => void send()}
              >
                {busy ? 'Sending…' : 'Send request'}
              </Button>
            </>
          ) : null}
        </Card>
        <Card className="flex flex-col gap-1.5 p-3">
          <h2 className="text-title-sm font-semibold">My requests</h2>
          {leave && leave.requests.length === 0 ? (
            <p className="text-body-lg text-muted-foreground">Nothing asked for.</p>
          ) : null}
          <ul aria-label="My requests" className="grid">
            {leave?.requests.map((r) => (
              <li
                key={r.id}
                className="flex items-center justify-between gap-1 border-b py-1 text-body-lg last:border-0"
              >
                <span>
                  <span className="block font-semibold">{span(r)}</span>
                  <span className="text-muted-foreground">
                    {r.policyName} · {hoursText(r.seconds)} hours
                    {r.rejectReason ? ` · ${r.rejectReason}` : ''}
                  </span>
                </span>
                <StatusPill tone={LOOK[r.status].tone}>{LOOK[r.status].label}</StatusPill>
              </li>
            ))}
          </ul>
          <p className="mt-auto text-body text-muted-foreground">
            When leave is approved you come off your shifts on those days. Ask your manager to
            change or cancel a request.
          </p>
        </Card>
      </main>
    </>
  );
}
