/*
 * Leave balances (docs/phase-6-plan.md §5, slice 6), pure. Balances are whole seconds, counted per calendar year: a
 * yearly grant on January 1, accrual on hours worked (exact: the year's worked seconds times the rate, rounded down
 * once, so splitting the time differently never earns more or less), an optional cap that stops grants and accrual, and
 * an optional carry-over limit into the next year. Adjustments (typed by payroll) and leave taken move it either way.
 */

export interface LeaveRule {
  /** Seconds earned per second worked, in parts per million (1 hour per 30 hours = 33 333). 0: none. */
  readonly accrualPpm: number;
  /** Granted on January 1 of each year, in seconds. */
  readonly yearlyGrantSeconds: number;
  /** The most the balance holds: grants and accrual stop there. Null: no cap. */
  readonly capSeconds: number | null;
  /** The most carried into the next year (what is left over is lost). Null: everything. */
  readonly carryOverSeconds: number | null;
}

export interface LeaveEvent {
  /** YYYY-MM-DD: the trading day worked, the first day of the leave, the day of the adjustment. */
  readonly day: string;
  readonly kind: 'worked' | 'taken' | 'adjusted';
  /** Worked and taken are positive; an adjustment may be negative. */
  readonly seconds: number;
}

export interface LeaveBalance {
  /** What is left on `asOf`, leave already booked for later this year taken off. */
  availableSeconds: number;
  /** Carried in from last year. */
  carriedSeconds: number;
  /** Granted and accrued this year (after the cap). */
  earnedSeconds: number;
  takenSeconds: number;
  adjustedSeconds: number;
}

const yearOf = (day: string) => Number(day.slice(0, 4));
const earnedFor = (workedSeconds: number, ppm: number) =>
  Number((BigInt(workedSeconds) * BigInt(ppm)) / 1_000_000n);

/**
 * The balance on `asOf`. Worked time after `asOf` is not counted; leave taken (approved, booked) counts from its first
 * day, and leave booked in a later year counts in `asOf`'s year, so the balance never promises what is booked already.
 */
export function leaveBalance(
  rule: LeaveRule,
  events: readonly LeaveEvent[],
  asOf: string,
): LeaveBalance {
  const last = yearOf(asOf);
  const counted = events
    .filter((e) => e.kind !== 'worked' || e.day <= asOf)
    .map((e) => ({ ...e, year: Math.min(yearOf(e.day), last) }))
    .sort((a, b) => a.day.localeCompare(b.day) || a.kind.localeCompare(b.kind));
  const first = Math.min(last, ...counted.map((e) => e.year));
  let balance = 0;
  let year = emptyYear();
  for (let y = first; y <= last; y++) {
    const carried =
      y === first
        ? 0
        : rule.carryOverSeconds === null || balance <= 0
          ? balance
          : Math.min(balance, rule.carryOverSeconds);
    balance = carried;
    year = emptyYear();
    year.carriedSeconds = carried;
    const add = (seconds: number) => {
      const room = rule.capSeconds === null ? seconds : Math.max(0, rule.capSeconds - balance);
      const given = Math.min(seconds, room);
      balance += given;
      year.earnedSeconds += given;
    };
    add(rule.yearlyGrantSeconds);
    let worked = 0;
    for (const e of counted.filter((x) => x.year === y)) {
      if (e.kind === 'worked') {
        const before = earnedFor(worked, rule.accrualPpm);
        worked += e.seconds;
        add(earnedFor(worked, rule.accrualPpm) - before);
      } else if (e.kind === 'taken') {
        balance -= e.seconds;
        year.takenSeconds += e.seconds;
      } else {
        balance += e.seconds;
        year.adjustedSeconds += e.seconds;
      }
    }
  }
  return { ...year, availableSeconds: balance };
}

function emptyYear(): Omit<LeaveBalance, 'availableSeconds'> {
  return { carriedSeconds: 0, earnedSeconds: 0, takenSeconds: 0, adjustedSeconds: 0 };
}

const DAY_MS = 86_400_000;

/** Every day from `from` to `to` (YYYY-MM-DD, both included). */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += DAY_MS)
    out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/**
 * The seconds of a leave request that fall between two days: spread evenly over its days, the remainder to the first
 * ones, so a request split over two pay periods adds up to the second.
 */
export function leaveSecondsIn(
  request: { readonly startsOn: string; readonly endsOn: string; readonly seconds: number },
  from: string,
  to: string,
): number {
  const days = daysBetween(request.startsOn, request.endsOn);
  if (days.length === 0) return 0;
  const base = Math.floor(request.seconds / days.length);
  const rest = request.seconds - base * days.length;
  return days.reduce(
    (sum, d, i) => (d >= from && d <= to ? sum + base + (i < rest ? 1 : 0) : sum),
    0,
  );
}
