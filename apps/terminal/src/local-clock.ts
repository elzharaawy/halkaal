import { type ClockState, type TimeEntryView } from '@tably/domain';

/*
 * The clock on this tablet while the Relay cannot be reached (phase 6 slice 3). The last answer the Relay gave is
 * kept with the time it was true (`asOf`); a change made offline moves the open entry on to the moment of the change
 * (worked or break time, whichever was running), then applies it with the Relay's rules and errors. The Relay
 * recalculates everything when the queued change arrives, so this is only what the person sees meanwhile.
 */

export interface LocalClock {
  state: ClockState;
  asOf: string;
}

export type ClockStep =
  | { kind: 'in'; jobRoleId: string | null; id: string }
  | { kind: 'out' }
  | { kind: 'break-start' }
  | { kind: 'break-end' };

/** A rule that said no, with the Relay's status and code. */
export class ClockRefused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const seconds = (from: string, to: string) =>
  Math.max(0, Math.floor((Date.parse(to) - Date.parse(from)) / 1000));

/** The open entry as it is at `to`, counted on from `from`. */
function advance(v: TimeEntryView, from: string, to: string): TimeEntryView {
  if (v.clockedOutAt) return v;
  const s = seconds(from, to);
  return v.onBreakSince
    ? { ...v, breakSeconds: v.breakSeconds + s }
    : { ...v, workedSeconds: v.workedSeconds + s };
}

function withOpen(state: ClockState, open: TimeEntryView | null, entry: TimeEntryView): ClockState {
  const today = state.today.some((t) => t.entryId === entry.entryId)
    ? state.today.map((t) => (t.entryId === entry.entryId ? entry : t))
    : [...state.today, entry];
  return { ...state, open, today };
}

/** The clock as it is now (no change), for showing it offline. */
export function clockAt(c: LocalClock, at: string): LocalClock {
  const open = c.state.open ? advance(c.state.open, c.asOf, at) : null;
  return { state: open ? withOpen(c.state, open, open) : c.state, asOf: at };
}

/** Apply one step at `at` (ISO, this tablet's clock). Throws ClockRefused like the Relay would. */
export function applyClock(c: LocalClock, step: ClockStep, at: string): LocalClock {
  const now = clockAt(c, at);
  const { state } = now;
  const open = state.open;
  if (step.kind === 'in') {
    if (open) throw new ClockRefused(409, 'ALREADY_CLOCKED_IN', 'You are already clocked in');
    const roles = state.jobRoles;
    if (step.jobRoleId ? !roles.some((r) => r.id === step.jobRoleId) : roles.length > 0)
      throw new ClockRefused(
        409,
        'NOT_YOUR_JOB_ROLE',
        roles.length ? 'Choose one of your job roles' : 'That is not one of your job roles',
      );
    const entry: TimeEntryView = {
      entryId: step.id,
      jobRoleId: step.jobRoleId,
      jobRoleName: roles.find((r) => r.id === step.jobRoleId)?.name ?? null,
      clockedInAt: at,
      clockedOutAt: null,
      onBreakSince: null,
      workedSeconds: 0,
      breakSeconds: 0,
    };
    return { state: withOpen(state, entry, entry), asOf: at };
  }
  if (!open) throw new ClockRefused(409, 'NOT_CLOCKED_IN', 'You are not clocked in');
  let next: TimeEntryView;
  switch (step.kind) {
    case 'out':
      next = { ...open, clockedOutAt: at, onBreakSince: null };
      return { state: withOpen(state, null, next), asOf: at };
    case 'break-start':
      if (open.onBreakSince) throw new ClockRefused(409, 'ON_BREAK', 'You are already on a break');
      next = { ...open, onBreakSince: at };
      break;
    case 'break-end':
      if (!open.onBreakSince) throw new ClockRefused(409, 'NOT_ON_BREAK', 'You are not on a break');
      next = { ...open, onBreakSince: null };
      break;
  }
  return { state: withOpen(state, next, next), asOf: at };
}
