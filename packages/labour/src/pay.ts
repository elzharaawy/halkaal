import { type TimeEntry } from './time';

/*
 * Overtime and gross pay estimates (docs/phase-6-plan.md §4-5), pure. Tably's gross is an estimate and a check: the
 * payroll provider calculates the real pay. Durations are whole seconds, money whole cents.
 */

/** Overtime rules Tably models (`OVERTIME_RULES` in @tably/domain). */
export type OvertimeRule = 'weekly40';

export interface SplitEntry {
  readonly id: string;
  /** The trading day the entry started in (YYYY-MM-DD): it decides the workweek. */
  readonly tradingDay: string;
  /** For the order within a week. */
  readonly clockedInAt: string;
  readonly workedSeconds: number;
}

export interface Split {
  regularSeconds: number;
  overtimeSeconds: number;
  doubleTimeSeconds: number;
}

const DAY_MS = 86_400_000;
export const WEEK_THRESHOLD_SECONDS = 40 * 3600;

/** The first day (YYYY-MM-DD) of the workweek holding `day`, for a week starting on `workweekStart` (0 = Sunday). */
export function workweekOf(day: string, workweekStart: number): string {
  const t = Date.parse(`${day}T00:00:00Z`);
  const weekday = new Date(t).getUTCDay();
  const back = (weekday - workweekStart + 7) % 7;
  return new Date(t - back * DAY_MS).toISOString().slice(0, 10);
}

/**
 * Regular, overtime and double-time seconds per entry. `weekly40`: within each workweek, in clock-in order, time past 40
 * hours is overtime (FLSA). Each entry's parts add up to its time worked.
 */
export function splitOvertime(
  entries: readonly SplitEntry[],
  rule: OvertimeRule,
  workweekStart: number,
): Map<string, Split> {
  const out = new Map<string, Split>();
  if (rule !== 'weekly40') throw new Error(`Unknown overtime rule ${String(rule)}`);
  const sorted = [...entries].sort(
    (a, b) => a.clockedInAt.localeCompare(b.clockedInAt) || a.id.localeCompare(b.id),
  );
  const soFar = new Map<string, number>();
  for (const e of sorted) {
    const week = workweekOf(e.tradingDay, workweekStart);
    const before = soFar.get(week) ?? 0;
    const room = Math.max(0, WEEK_THRESHOLD_SECONDS - before);
    const regular = Math.min(room, e.workedSeconds);
    out.set(e.id, {
      regularSeconds: regular,
      overtimeSeconds: e.workedSeconds - regular,
      doubleTimeSeconds: 0,
    });
    soFar.set(week, before + e.workedSeconds);
  }
  return out;
}

/**
 * Gross pay for one entry at `rateMinor` cents an hour: regular at 1×, overtime at 1.5×, double time at 2×, rounded half
 * to even once, exactly (no floats).
 */
export function grossEstimate(split: Split, rateMinor: number): number {
  const r = BigInt(rateMinor);
  // In half-cents per hour: 2 × regular + 3 × overtime + 4 × double, over 2 × 3600 seconds.
  const num =
    (2n * BigInt(split.regularSeconds) +
      3n * BigInt(split.overtimeSeconds) +
      4n * BigInt(split.doubleTimeSeconds)) *
    r;
  const den = 7200n;
  const q = num / den;
  const rem = num % den;
  const twice = 2n * rem;
  const up = twice > den || (twice === den && q % 2n === 1n);
  return Number(up ? q + 1n : q);
}

/** A time rounded to the nearest `minutes` (0 = unchanged), halves up, as the owner's rounding rule says. */
export function roundTime(iso: string, minutes: number): string {
  if (!minutes) return iso;
  const step = minutes * 60_000;
  return new Date(Math.floor((Date.parse(iso) + step / 2) / step) * step).toISOString();
}

/** An entry with its clock times and breaks rounded (for paid time). */
export function roundEntry(entry: TimeEntry, minutes: number): TimeEntry {
  if (!minutes) return entry;
  const r = (t: string | null) => (t ? roundTime(t, minutes) : null);
  return {
    clockedInAt: roundTime(entry.clockedInAt, minutes),
    clockedOutAt: r(entry.clockedOutAt),
    breaks: entry.breaks.map((b) => ({
      ...b,
      startedAt: roundTime(b.startedAt, minutes),
      endedAt: r(b.endedAt),
    })),
  };
}
