import type { BadgeTone } from '@tably/ui';

/**
 * Where a pay period's payroll is, as a pill (`ready`: approved, not sent yet; `reversed`: its run was reversed and the
 * timesheets are open for the corrected run).
 */
export const PAY_RUN_PILL: Record<
  'open' | 'ready' | 'exported' | 'imported' | 'posted' | 'reversed',
  { label: string; tone: BadgeTone }
> = {
  open: { label: 'Timesheets open', tone: 'neutral' },
  ready: { label: 'Ready to send', tone: 'warning' },
  exported: { label: 'Sent to payroll', tone: 'info' },
  imported: { label: 'Results imported', tone: 'primary' },
  posted: { label: 'Posted', tone: 'success' },
  reversed: { label: 'Reversed · to correct', tone: 'danger' },
};

const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
export const shortDay = (day: string) => DAY.format(new Date(`${day}T00:00:00Z`));
export const periodRange = (p: { startsOn: string; endsOn: string }) =>
  `${shortDay(p.startsOn)} – ${shortDay(p.endsOn)}`;

/** A CSV cell, quoted when needed; a leading = + - @ is prefixed so a spreadsheet never runs it as a formula. */
export const csvCell = (v: string) => {
  const safe = /^[=+\-@]/.test(v) && !/^-?\d/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
