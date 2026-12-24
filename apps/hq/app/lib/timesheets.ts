import {
  formatMinor,
  hoursLabel,
  looksLikeFormula,
  type PayPeriod,
  type TimeSnapshot,
  type Timesheets,
  type TimesheetRow,
  type TimesheetStatus,
} from '@tably/domain';
import type { BadgeTone } from '@tably/ui';

const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** "Dec 15 – Dec 21". */
export const periodLabel = (p: Pick<PayPeriod, 'startsOn' | 'endsOn'>) =>
  `${DAY.format(new Date(`${p.startsOn}T00:00:00Z`))} – ${DAY.format(new Date(`${p.endsOn}T00:00:00Z`))}`;

/** "Thu Dec 18". */
export const dayLabel = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });

/** "16:02" in the location's time zone. */
export const wallClock = (iso: string, timezone: string) =>
  new Date(iso).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: timezone,
  });

/** "16:02 – 23:10", or "16:02 – no clock out". */
export const spanLabel = (s: Pick<TimeSnapshot, 'clockedInAt' | 'clockedOutAt'>, tz: string) =>
  `${wallClock(s.clockedInAt, tz)} – ${s.clockedOutAt ? wallClock(s.clockedOutAt, tz) : 'no clock out'}`;

export const STATUS_PILL: Record<
  TimesheetStatus,
  { tone: BadgeTone; label: (r: TimesheetRow) => string }
> = {
  open_entry: { tone: 'danger', label: () => 'Still clocked in' },
  edit_waiting: {
    tone: 'warning',
    label: (r) => `${r.pendingEdits} edit${r.pendingEdits === 1 ? '' : 's'} to approve`,
  },
  missed_break: { tone: 'warning', label: () => 'Missed break' },
  ready: { tone: 'success', label: () => 'Ready' },
  approved: {
    tone: 'success',
    label: (r) => (r.approved?.selfApproved ? 'Self-approved (owner)' : 'Approved'),
  },
};

/** Timesheets as CSV rows (header first): what the page's table shows. */
export function timesheetRows(t: Timesheets): string[][] {
  const head = [
    'Staff',
    'Shifts',
    'Rota hours',
    'Regular hours',
    'Overtime hours',
    'Break hours',
    'Missed breaks',
  ];
  if (t.canSeePay) head.push('Gross estimate', 'Tips');
  head.push('Status');
  return [
    head,
    ...t.rows.map((r) => {
      const row = [
        // Typed by somebody: never a formula in their spreadsheet (as `reportCsv` does).
        looksLikeFormula(r.name) ? `'${r.name}` : r.name,
        String(r.shifts),
        hoursLabel(r.rotaSeconds),
        hoursLabel(r.regularSeconds),
        hoursLabel(r.overtimeSeconds),
        hoursLabel(r.breakSeconds),
        String(r.missedBreaks),
      ];
      if (t.canSeePay)
        row.push(
          r.grossMinor === null ? '' : formatMinor(r.grossMinor),
          r.tipsMinor === null ? '' : formatMinor(r.tipsMinor),
        );
      row.push(STATUS_PILL[r.status].label(r));
      return row;
    }),
  ];
}
