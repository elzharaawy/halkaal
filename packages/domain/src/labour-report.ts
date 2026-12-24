import { z } from 'zod';
import { dayCell, moneyCell, numberCell, rowOf, totalRow, type ReportTable } from './report-table';
import { uuidSchema } from './schemas';

/*
 * The labour report (phase 6 slice 8, docs/phase-6-plan.md): hours and labour cost by job role, day and location against
 * net sales from the books, with the rota's hours beside the hours worked. Cost follows the rota's rule (gap closed
 * after slice 5): people's own rates only for `payroll:run`; everyone else gets every hour at its job role's standard
 * rate and no salaries, so no total, row or change in one gives a person's pay away.
 */

export const LABOUR_COST_BASES = ['pay_rates', 'standard_rates'] as const;
export type LabourCostBasis = (typeof LABOUR_COST_BASES)[number];

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');

export const labourReportQuerySchema = z.object({
  from: isoDay,
  to: isoDay,
  /** One location; left out = every location the member may see in the business. */
  locationId: uuidSchema.optional(),
});
export type LabourReportQuery = z.infer<typeof labourReportQuerySchema>;

const seconds = z.number().int();
const minor = z.number().int();
const ppm = z.number().int().nullable();

export const labourReportSchema = z.object({
  businessId: uuidSchema,
  from: isoDay,
  to: isoDay,
  locations: z.array(z.object({ id: uuidSchema, name: z.string() })),
  costBasis: z.enum(LABOUR_COST_BASES),
  totals: z.object({
    /** Worked (after breaks and rounding), all hourly time. */
    seconds,
    overtimeSeconds: seconds,
    /** Hourly time with no rate (no job role, or no rate for it): counted in hours, not in cost. */
    unpricedSeconds: seconds,
    hourlyCostMinor: minor,
    /** Null when hidden (not `payroll:run`). */
    salariedCostMinor: minor.nullable(),
    costMinor: minor,
    rotaSeconds: seconds,
    /** Revenue of the sale and refund entries of these trading days. */
    netSalesMinor: minor,
    labourPpm: ppm,
    salesPerLabourHourMinor: minor.nullable(),
    /** The locations' labour target when they all share one, else null. */
    targetPpm: ppm,
  }),
  byRole: z.array(
    z.object({
      jobRoleId: uuidSchema.nullable(),
      name: z.string(),
      seconds,
      overtimeSeconds: seconds,
      unpricedSeconds: seconds,
      costMinor: minor,
      salesPpm: ppm,
      rotaSeconds: seconds,
    }),
  ),
  /** Salaried staff in the range: null when hidden. */
  salaried: z.object({ people: z.number().int(), costMinor: minor, salesPpm: ppm }).nullable(),
  byDay: z.array(
    z.object({
      day: isoDay,
      seconds,
      costMinor: minor,
      netSalesMinor: minor,
      labourPpm: ppm,
      rotaSeconds: seconds,
    }),
  ),
  byLocation: z.array(
    z.object({
      locationId: uuidSchema,
      name: z.string(),
      seconds,
      overtimeSeconds: seconds,
      costMinor: minor,
      netSalesMinor: minor,
      labourPpm: ppm,
      targetPpm: z.number().int(),
    }),
  ),
});
export type LabourReport = z.infer<typeof labourReportSchema>;

const DAY_MS = 86_400_000;
/** Days from `from` to `to`, both counted (0 when `to` is before `from`). */
export const daysInclusive = (from: string, to: string): number =>
  Math.max(
    0,
    Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1,
  );

/** Integer division rounded half-even, exact (BigInt). */
function divHalfEven(num: bigint, den: bigint): number {
  const q = num / den;
  const r = num % den;
  const twice = 2n * r;
  if (twice > den || (twice === den && q % 2n !== 0n)) return Number(q + 1n);
  return Number(q);
}

/** A yearly salary's share for `days` days: yearly × days / 365, half-even (a leap year is not special-cased). */
export function salaryForDays(yearlyMinor: number, days: number): number {
  if (days <= 0 || yearlyMinor <= 0) return 0;
  return divHalfEven(BigInt(yearlyMinor) * BigInt(days), 365n);
}

/**
 * The days of [from, to] someone was employed, from their start and end dates (either may be unknown): the salaried
 * cost covers only those.
 */
export function employedDays(
  range: { from: string; to: string },
  employed: { startedOn: string | null; endedOn: string | null },
): number {
  const from =
    employed.startedOn && employed.startedOn > range.from ? employed.startedOn : range.from;
  const to = employed.endedOn && employed.endedOn < range.to ? employed.endedOn : range.to;
  return daysInclusive(from, to);
}

/** Net sales per labour hour, half-even cents; null with no hours. */
export function salesPerLabourHour(netSalesMinor: number, seconds: number): number | null {
  if (seconds <= 0) return null;
  return divHalfEven(BigInt(netSalesMinor) * 3600n, BigInt(seconds));
}

const hours = (s: number) => numberCell(s / 3600, 2);
const pct = (p: number | null) => (p === null ? '' : numberCell(p / 10_000, 1));

/** The report's tables: one row per job role, salaried, then the total; by day and location too in Excel and PDF. */
export function labourTables(r: LabourReport): ReportTable[] {
  return [
    {
      title: 'By job role',
      head: [
        'Job role',
        'Hours',
        'Overtime hours',
        'Cost',
        '% of sales',
        'Rota hours',
        'Difference hours',
      ],
      rows: [
        ...r.byRole.map((x) =>
          rowOf(
            x.name,
            hours(x.seconds),
            hours(x.overtimeSeconds),
            moneyCell(x.costMinor),
            pct(x.salesPpm),
            hours(x.rotaSeconds),
            hours(x.seconds - x.rotaSeconds),
          ),
        ),
        ...(r.salaried
          ? [
              rowOf(
                'Salaried',
                '',
                '',
                moneyCell(r.salaried.costMinor),
                pct(r.salaried.salesPpm),
                '',
                '',
              ),
            ]
          : []),
        totalRow(
          'Total',
          hours(r.totals.seconds),
          hours(r.totals.overtimeSeconds),
          moneyCell(r.totals.costMinor),
          pct(r.totals.labourPpm),
          hours(r.totals.rotaSeconds),
          hours(r.totals.seconds - r.totals.rotaSeconds),
        ),
      ],
    },
    {
      title: 'Sales and cost basis',
      head: [],
      rows: [
        rowOf('Net sales', moneyCell(r.totals.netSalesMinor)),
        rowOf(
          'Cost basis',
          r.costBasis === 'pay_rates' ? 'Pay rates' : "Job roles' standard rates, no salaries",
        ),
      ],
    },
    {
      title: 'By day',
      only: 'files',
      head: ['Day', 'Hours', 'Cost', 'Net sales', '% of sales', 'Rota hours'],
      rows: r.byDay.map((d) =>
        rowOf(
          dayCell(d.day),
          hours(d.seconds),
          moneyCell(d.costMinor),
          moneyCell(d.netSalesMinor),
          pct(d.labourPpm),
          hours(d.rotaSeconds),
        ),
      ),
    },
    {
      title: 'By location',
      only: 'files',
      head: ['Location', 'Hours', 'Overtime hours', 'Cost', 'Net sales', '% of sales', 'Target %'],
      rows: r.byLocation.map((l) =>
        rowOf(
          l.name,
          hours(l.seconds),
          hours(l.overtimeSeconds),
          moneyCell(l.costMinor),
          moneyCell(l.netSalesMinor),
          pct(l.labourPpm),
          pct(l.targetPpm),
        ),
      ),
    },
  ];
}
