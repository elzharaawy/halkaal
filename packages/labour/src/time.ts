/*
 * Time worked (docs/phase-6-plan.md §5), pure: the API and the Relay both use it. Times are ISO instants; durations are
 * whole seconds. Breaks outside the entry, or overlapping each other, count once.
 */

export interface TimeBreak {
  readonly startedAt: string;
  /** Null while the break is still going. */
  readonly endedAt: string | null;
  readonly paid: boolean;
}

export interface TimeEntry {
  readonly clockedInAt: string;
  /** Null while the person is still clocked in. */
  readonly clockedOutAt: string | null;
  readonly breaks: readonly TimeBreak[];
}

/** A location's automatic unpaid break: so many minutes, after a shift of so many minutes, unless a break was clocked. */
export interface BreakPolicy {
  readonly autoBreakMinutes: number | null;
  readonly autoBreakAfterMinutes: number | null;
}

export class LabourError extends Error {
  constructor(
    readonly code: 'BAD_TIMES',
    message: string,
  ) {
    super(message);
    this.name = 'LabourError';
  }
}

const ms = (iso: string) => {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) throw new LabourError('BAD_TIMES', `Not a time: ${iso}`);
  return t;
};

/** The span of an entry in ms: clock in to clock out, or to `now` while open. */
function span(entry: TimeEntry, now: string): [number, number] {
  const from = ms(entry.clockedInAt);
  const to = ms(entry.clockedOutAt ?? now);
  if (to < from) throw new LabourError('BAD_TIMES', 'Clocked out before clocking in');
  return [from, to];
}

/** Milliseconds of unpaid break inside [from, to], overlaps counted once. */
function unpaidMs(entry: TimeEntry, from: number, to: number, now: string): number {
  const parts = entry.breaks
    .filter((b) => !b.paid)
    .map((b) => [Math.max(ms(b.startedAt), from), Math.min(ms(b.endedAt ?? now), to)] as const)
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  let total = 0;
  let end = -Infinity;
  for (const [a, b] of parts) {
    const start = Math.max(a, end);
    if (b > start) total += b - start;
    end = Math.max(end, b);
  }
  return total;
}

/**
 * Seconds worked: the span less unpaid breaks. With an automatic break policy and no unpaid break clocked, a shift longer
 * than the threshold loses the automatic break (never below zero).
 */
export function workedSeconds(entry: TimeEntry, now: string, policy?: BreakPolicy): number {
  const [from, to] = span(entry, now);
  let worked = to - from - unpaidMs(entry, from, to, now);
  const clocked = entry.breaks.some((b) => !b.paid);
  if (
    policy?.autoBreakMinutes &&
    policy.autoBreakAfterMinutes &&
    !clocked &&
    worked > policy.autoBreakAfterMinutes * 60_000
  )
    worked -= policy.autoBreakMinutes * 60_000;
  return Math.max(0, Math.floor(worked / 1000));
}

/** Seconds of unpaid break taken so far (clocked, not automatic). */
export function breakSeconds(entry: TimeEntry, now: string): number {
  const [from, to] = span(entry, now);
  return Math.floor(unpaidMs(entry, from, to, now) / 1000);
}

export const CHECK_CODES = ['no_break', 'still_open', 'short_rest'] as const;
export type CheckCode = (typeof CHECK_CODES)[number];

/** A shift longer than this without an unpaid break is flagged (the provider decides any premium). */
export const BREAK_AFTER_SECONDS = 6 * 3600;
/** An entry open longer than this probably missed its clock out. */
export const STILL_OPEN_SECONDS = 16 * 3600;
/** Less rest than this between two shifts is flagged. */
export const SHORT_REST_SECONDS = 8 * 3600;

/**
 * What a manager should look at for one entry, given the entry before it for the same person (if any): a long shift
 * without a break, an entry still open after many hours, too little rest since the last shift. Warnings only.
 */
export function checks(
  entry: TimeEntry,
  now: string,
  options: { previous?: TimeEntry | null; policy?: BreakPolicy } = {},
): CheckCode[] {
  const out: CheckCode[] = [];
  const auto = Boolean(options.policy?.autoBreakMinutes);
  if (!auto && breakSeconds(entry, now) === 0 && workedSeconds(entry, now) > BREAK_AFTER_SECONDS)
    out.push('no_break');
  if (entry.clockedOutAt === null && (ms(now) - ms(entry.clockedInAt)) / 1000 > STILL_OPEN_SECONDS)
    out.push('still_open');
  const prev = options.previous;
  if (
    prev?.clockedOutAt &&
    (ms(entry.clockedInAt) - ms(prev.clockedOutAt)) / 1000 < SHORT_REST_SECONDS
  )
    out.push('short_rest');
  return out;
}

export const CHECK_LABEL: Record<CheckCode, string> = {
  no_break: 'No break in a long shift',
  still_open: 'Still clocked in after 16 hours',
  short_rest: 'Less than 8 hours since the last shift',
};
