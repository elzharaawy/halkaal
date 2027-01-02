import { z } from 'zod';
import type { Permission } from './enums';
import { addDays, REPORTS, reportKeySchema, type ReportKey } from './report-schemas';
import { REPORT_FORMATS } from './report-table';
import { uuidSchema } from './schemas';

/**
 * Scheduled reports (phase 5 slice 8): a report e-mailed to members as a CSV, Excel or PDF file. Each person gets
 * it only if their own role may see it (decision 8). A schedule runs on its location's clock.
 */

export const SCHEDULE_CADENCES = ['daily', 'weekly', 'monthly'] as const;
export type ScheduleCadence = (typeof SCHEDULE_CADENCES)[number];

/** The trading days a send covers, counted from the trading day it goes out on. */
export const SCHEDULE_COVERS = [
  { key: 'today', label: 'That trading day' },
  { key: 'yesterday', label: 'The trading day before' },
  { key: 'last-7-days', label: 'The 7 days before' },
  { key: 'month-to-date', label: 'The month so far' },
  { key: 'last-month', label: 'The month before' },
] as const;
export type ScheduleCovers = (typeof SCHEDULE_COVERS)[number]['key'];
const COVER_KEYS = SCHEDULE_COVERS.map((c) => c.key) as [ScheduleCovers, ...ScheduleCovers[]];

export const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

/** What a role needs to see a report (the finance ones also need the whole business). */
export function reportPermission(key: ReportKey): Permission {
  const { section } = REPORTS.find((r) => r.key === key)!;
  if (key === 'table-orders') return 'reports:table_orders';
  if (key === 'customer-ledger') return 'reports:customer_ledger';
  if (key === 'supplier-aging') return 'reports:supplier_aging';
  if (key === 'write-offs') return 'reports:write_offs';
  if (key === 'staff-credit') return 'reports:staff_credit';
  if (key === 'credit-transfers') return 'reports:credit_transfers';
  if (key === 'kitchen-reprints') return 'reports:kitchen_reprints';
  if (key === 'cash-flow') return 'finance:cash_flow';
  if (section === 'finance') return 'finance:view';
  return section === 'inventory' ? 'inventory:view' : 'reports:read';
}

/**
 * Inventory reports are one location's (what was bought can be all of them); the balance sheet and sales tax are always
 * the whole business's.
 */
export const reportNeedsLocation = (key: ReportKey): boolean =>
  key !== 'purchasing-spend' && REPORTS.find((r) => r.key === key)!.section === 'inventory';
export const reportIsConsolidated = (key: ReportKey): boolean =>
  key === 'balance-sheet' || key === 'sales-tax';
/** What names who owes money is opened, never sent. */
export const reportCanBeSent = (key: ReportKey): boolean =>
  !['customer-ledger', 'write-offs', 'staff-credit', 'credit-transfers'].includes(key);

export const reportScheduleInputSchema = z
  .object({
    reportKey: reportKeySchema,
    /** One location's report; null = every location the recipient may see. */
    locationId: uuidSchema.nullable(),
    cadence: z.enum(SCHEDULE_CADENCES),
    /** 0 Sunday to 6 Saturday, weekly ones only. */
    weekday: z.number().int().min(0).max(6).nullable().default(null),
    /** Minutes after midnight on the location's clock (23:30 = 1 410). Monthly ones go out on the 1st. */
    minuteOfDay: z.number().int().min(0).max(1_439),
    covers: z.enum(COVER_KEYS),
    /** The file attached. */
    format: z.enum(REPORT_FORMATS).default('csv'),
    membershipIds: z.array(uuidSchema).min(1, 'Choose who gets it').max(50),
  })
  .refine((s) => s.cadence !== 'weekly' || s.weekday !== null, {
    message: 'Choose the day of the week',
    path: ['weekday'],
  })
  .refine((s) => !reportNeedsLocation(s.reportKey) || s.locationId !== null, {
    message: 'Choose a location for an inventory report',
    path: ['locationId'],
  })
  .refine((s) => reportCanBeSent(s.reportKey), {
    message: 'The customer ledger holds guests’ names and is not sent by e-mail',
    path: ['reportKey'],
  });
export type ReportScheduleInput = z.infer<typeof reportScheduleInputSchema>;

export const reportScheduleSchema = z.object({
  id: uuidSchema,
  reportKey: reportKeySchema,
  locationId: uuidSchema.nullable(),
  locationName: z.string().nullable(),
  cadence: z.enum(SCHEDULE_CADENCES),
  weekday: z.number().int().nullable(),
  minuteOfDay: z.number().int(),
  covers: z.enum(COVER_KEYS),
  format: z.enum(REPORT_FORMATS),
  recipients: z.array(z.object({ membershipId: uuidSchema, name: z.string() })),
  createdByName: z.string(),
  nextRunAt: z.string(),
  lastSentAt: z.string().nullable(),
  /** What went wrong the last time, in words; null when it went out to everyone. */
  lastProblem: z.string().nullable(),
  canEdit: z.boolean(),
});
export type ReportSchedule = z.infer<typeof reportScheduleSchema>;

export const reportSchedulesSchema = z.object({
  schedules: z.array(reportScheduleSchema),
  /** Members of the business with an e-mail address. */
  people: z.array(z.object({ membershipId: uuidSchema, name: z.string(), roleName: z.string() })),
  /** False while Tably has no mail service set up: schedules are kept, but nothing is sent. */
  emailConfigured: z.boolean(),
});
export type ReportSchedules = z.infer<typeof reportSchedulesSchema>;

/** What stands above a report in its Excel and PDF files. */
export const reportHeaderSchema = z.object({
  businessName: z.string(),
  /** The location asked for; null = none was. */
  locationName: z.string().nullable(),
  /** The clock its times are written on: the location's, or the business's first venue's. */
  timezone: z.string(),
  /** The logo of Settings > Receipts: a PNG as base64. */
  logo: z.string().nullable(),
});
export type ReportHeader = z.infer<typeof reportHeaderSchema>;

/** "11:30 pm" */
export function clockLabel(minuteOfDay: number): string {
  const h = Math.floor(minuteOfDay / 60);
  const m = minuteOfDay % 60;
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

/** "Every day 11:30 pm", "Mondays 7:00 am", "Monthly, on the 1st, 7:00 am" */
export function cadenceLabel(
  s: Pick<ReportScheduleInput, 'cadence' | 'weekday' | 'minuteOfDay'>,
): string {
  const at = clockLabel(s.minuteOfDay);
  if (s.cadence === 'daily') return `Every day ${at}`;
  if (s.cadence === 'weekly') return `${WEEKDAY_NAMES[s.weekday ?? 0]}s ${at}`;
  return `Monthly, on the 1st, ${at}`;
}

/** The days a send covers, `today` being the trading day it goes out on. */
export function coveredDays(covers: ScheduleCovers, today: string): { from: string; to: string } {
  const monthStart = `${today.slice(0, 7)}-01`;
  switch (covers) {
    case 'today':
      return { from: today, to: today };
    case 'yesterday':
      return { from: addDays(today, -1), to: addDays(today, -1) };
    case 'last-7-days':
      return { from: addDays(today, -7), to: addDays(today, -1) };
    case 'month-to-date':
      return { from: monthStart, to: today };
    case 'last-month': {
      const to = addDays(monthStart, -1);
      return { from: `${to.slice(0, 7)}-01`, to };
    }
  }
}

/** The local date and minute of the day of an instant. */
function localParts(at: Date, timezone: string): { date: string; minute: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  ) as Record<string, string>;
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    minute: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

const MINUTE_MS = 60_000;
const asUtc = (date: string, minute: number) =>
  Date.parse(`${date}T00:00:00Z`) + minute * MINUTE_MS;

/**
 * When a local clock time comes on a day. A time the clocks skip (spring) is taken an hour later; one that comes twice
 * (autumn) is taken the first time.
 */
export function instantOf(date: string, minute: number, timezone: string): Date {
  const wanted = asUtc(date, minute);
  const found: number[] = [];
  // The offset is the same all day except around a change: try the ones in force a day either side.
  for (const probe of [wanted - 86_400_000, wanted + 86_400_000]) {
    const l = localParts(new Date(probe), timezone);
    const offset = asUtc(l.date, l.minute) - Math.floor(probe / MINUTE_MS) * MINUTE_MS;
    const at = wanted - offset;
    const back = localParts(new Date(at), timezone);
    if (back.date === date && back.minute === minute) found.push(at);
    else if (found.length === 0) found.push(Number.NaN, at);
  }
  const exact = found.filter((x, i) => !Number.isNaN(x) && !Number.isNaN(found[i - 1] ?? 0));
  if (exact.length) return new Date(Math.min(...exact));
  return new Date(Math.max(...found.filter((x) => !Number.isNaN(x))));
}

/** The first time a schedule goes out after an instant. */
export function nextRun(
  s: Pick<ReportScheduleInput, 'cadence' | 'weekday' | 'minuteOfDay'>,
  timezone: string,
  after: Date,
): Date {
  let date = localParts(after, timezone).date;
  // A month and a day always holds the next daily, weekly or monthly one.
  for (let i = 0; i < 33; i++, date = addDays(date, 1)) {
    const matches =
      s.cadence === 'daily' ||
      (s.cadence === 'weekly' && new Date(`${date}T00:00:00Z`).getUTCDay() === s.weekday) ||
      (s.cadence === 'monthly' && date.endsWith('-01'));
    if (!matches) continue;
    const at = instantOf(date, s.minuteOfDay, timezone);
    if (at > after) return at;
  }
  throw new Error('A schedule always has a next time');
}
