import { grossEstimate, splitOvertime, WEEK_THRESHOLD_SECONDS, type OvertimeRule } from './pay';

/*
 * The rota's planned labour (docs/phase-6-plan.md §5, slice 5), pure: planned hours, overtime by the same rule as the
 * timesheet, and the cost at each shift's rate. Open shifts (nobody yet) cost their job role's default rate and never
 * count towards anyone's overtime.
 */

export interface PlannedShift {
  readonly id: string;
  /** Null for an open shift. */
  readonly membershipId: string | null;
  readonly tradingDay: string;
  readonly startsAt: string;
  readonly endsAt: string;
  /** Unpaid break inside the shift. */
  readonly breakMinutes: number;
  /** Cents an hour for this shift (the person's rate for its job role on its day, else the role's default); null if none. */
  readonly rateMinor: number | null;
}

export interface ShiftCost {
  plannedSeconds: number;
  overtimeSeconds: number;
  /** Null when the shift has no rate. */
  costMinor: number | null;
}

export interface RotaCost {
  shifts: Map<string, ShiftCost>;
  plannedSeconds: number;
  overtimeSeconds: number;
  /** Sum of the shifts that have a rate. */
  costMinor: number;
  /** Shifts without a rate (left out of the cost). */
  unpriced: number;
  /** Per person: planned seconds in the week, and the day overtime starts (if it does). */
  people: Map<string, { plannedSeconds: number; overtimeFrom: string | null }>;
}

/** A shift's paid time: its span less the unpaid break, never below zero. */
export function plannedSeconds(s: Pick<PlannedShift, 'startsAt' | 'endsAt' | 'breakMinutes'>) {
  const span = Math.floor((Date.parse(s.endsAt) - Date.parse(s.startsAt)) / 1000);
  return Math.max(0, span - s.breakMinutes * 60);
}

/** Someone this close to the weekly threshold (or past it) is "near overtime" on the rota. */
export const NEAR_OVERTIME_SECONDS = WEEK_THRESHOLD_SECONDS - 4 * 3600;

/**
 * The planned cost of a set of shifts (a rota week, which is the location's workweek): each person's shifts split into
 * regular and overtime like a timesheet, each priced at its own rate.
 */
export function rotaCost(
  shifts: readonly PlannedShift[],
  rule: OvertimeRule,
  workweekStart: number,
): RotaCost {
  const out: RotaCost = {
    shifts: new Map(),
    plannedSeconds: 0,
    overtimeSeconds: 0,
    costMinor: 0,
    unpriced: 0,
    people: new Map(),
  };
  const byPerson = new Map<string, PlannedShift[]>();
  for (const s of shifts) {
    if (!s.membershipId) continue;
    const list = byPerson.get(s.membershipId) ?? [];
    list.push(s);
    byPerson.set(s.membershipId, list);
  }
  const splits = new Map<string, { regularSeconds: number; overtimeSeconds: number }>();
  for (const [person, list] of byPerson) {
    const split = splitOvertime(
      list.map((s) => ({
        id: s.id,
        tradingDay: s.tradingDay,
        clockedInAt: s.startsAt,
        workedSeconds: plannedSeconds(s),
      })),
      rule,
      workweekStart,
    );
    let planned = 0;
    let overtimeFrom: string | null = null;
    for (const s of [...list].sort((a, b) => a.startsAt.localeCompare(b.startsAt))) {
      const part = split.get(s.id)!;
      splits.set(s.id, part);
      planned += plannedSeconds(s);
      if (part.overtimeSeconds > 0 && !overtimeFrom) overtimeFrom = s.tradingDay;
    }
    out.people.set(person, { plannedSeconds: planned, overtimeFrom });
  }
  for (const s of shifts) {
    const seconds = plannedSeconds(s);
    const split = splits.get(s.id) ?? { regularSeconds: seconds, overtimeSeconds: 0 };
    const costMinor =
      s.rateMinor === null ? null : grossEstimate({ ...split, doubleTimeSeconds: 0 }, s.rateMinor);
    out.shifts.set(s.id, {
      plannedSeconds: seconds,
      overtimeSeconds: split.overtimeSeconds,
      costMinor,
    });
    out.plannedSeconds += seconds;
    out.overtimeSeconds += split.overtimeSeconds;
    if (costMinor === null) out.unpriced += 1;
    else out.costMinor += costMinor;
  }
  return out;
}

/** Labour cost as a share of sales, in parts per million (null without sales). */
export function labourPpm(costMinor: number, salesMinor: number | null): number | null {
  if (!salesMinor || salesMinor <= 0) return null;
  return Number((BigInt(costMinor) * 1_000_000n + BigInt(salesMinor) / 2n) / BigInt(salesMinor));
}
