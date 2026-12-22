import {
  minuteLabel,
  overlappingPeriods,
  parsePeriod,
  periodLabel,
  STOREFRONT_WEEKDAYS,
  WEEKDAY_NAMES,
  type OpeningPeriod,
} from '@tably/domain';

/** One row of the hours editor: times as typed. */
export interface HoursRow {
  key: string;
  weekday: number;
  opens: string;
  closes: string;
}

let rowKey = 0;
export const newRow = (weekday: number, opens = '', closes = ''): HoursRow => ({
  key: `row-${++rowKey}`,
  weekday,
  opens,
  closes,
});

/** The editor's rows: the saved periods in day order, and one blank ("Closed") row for a day with none. */
export function hoursRows(weekly: readonly OpeningPeriod[]): HoursRow[] {
  return STOREFRONT_WEEKDAYS.flatMap((d) => {
    const day = weekly
      .filter((p) => p.weekday === d)
      .toSorted((a, b) => a.opensMinute - b.opensMinute);
    if (day.length === 0) return [newRow(d)];
    return day.map((p) => newRow(d, minuteLabel(p.opensMinute), minuteLabel(p.closesMinute)));
  });
}

/** True when a row's times close after midnight (shown as "next day"). */
export const endsNextDay = (row: Pick<HoursRow, 'opens' | 'closes'>) => {
  const p = parsePeriod(row.opens, row.closes);
  return p !== null && p.closesMinute > 1_440;
};

/**
 * Reads the hours editor: rows of `periodWeekday` / `periodOpens` / `periodCloses` (a row with both times blank is
 * skipped; a closing time at or before the opening time is after midnight), the kept `closedDay`s and
 * `addClosedDay`. Answers the request body, or the message to show.
 */
export function readHours(
  form: FormData,
): { weekly: OpeningPeriod[]; closedDays: string[] } | string {
  const days = form.getAll('periodWeekday').map(String);
  const opens = form.getAll('periodOpens').map((v) => String(v).trim());
  const closes = form.getAll('periodCloses').map((v) => String(v).trim());
  const weekly: OpeningPeriod[] = [];
  for (const [i, d] of days.entries()) {
    const weekday = Number(d);
    const o = opens[i] ?? '';
    const c = closes[i] ?? '';
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) return 'Check the opening hours';
    if (!o && !c) continue;
    const p = parsePeriod(o, c);
    if (!p)
      return `Check ${WEEKDAY_NAMES[weekday]}: type times like 11:30 and 22:00 (a closing time before the opening time is after midnight)`;
    weekly.push({ weekday, ...p });
  }
  const clash = overlappingPeriods(weekly);
  if (clash) {
    const [a, b] = clash;
    return `${WEEKDAY_NAMES[a.weekday]} ${periodLabel(a)} overlaps ${WEEKDAY_NAMES[b.weekday]} ${periodLabel(b)}`;
  }
  const closedDays = form
    .getAll('closedDay')
    .map((d) => String(d).trim())
    .filter(Boolean);
  const added = String(form.get('addClosedDay') ?? '').trim();
  if (added && !closedDays.includes(added)) closedDays.push(added);
  return { weekly, closedDays: closedDays.sort() };
}
