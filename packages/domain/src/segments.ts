import { z } from 'zod';
import { formatMinor } from './money';
import {
  dayCell,
  filesTotal,
  moneyCell,
  numberCell,
  rowOf,
  type ReportTable,
} from './report-table';
import { uuidSchema } from './schemas';

/*
 * Customer segments (HQ > Customers > Segments): saved groups by visits, spending and last visit, to look at and to
 * export. Tably sends nothing to anybody in them; the list says who agreed to get offers.
 */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const count = z.number().int().min(0).max(100_000);
/** Up to $1,000,000. */
const amount = z.number().int().min(0).max(100_000_000);
const days = z.number().int().min(1).max(3650);

export const LAST_VISITS = ['any', 'within', 'not_within', 'never'] as const;

export const segmentRulesSchema = z
  .object({
    /** Visits and spending counted over this many days back; null = since they were added. */
    periodDays: days.nullable(),
    minVisits: count.nullable(),
    maxVisits: count.nullable(),
    minSpentMinor: amount.nullable(),
    maxSpentMinor: amount.nullable(),
    lastVisit: z.enum(LAST_VISITS),
    /** For `within` / `not_within`. */
    lastVisitDays: days.nullable(),
  })
  .refine((r) => r.minVisits === null || r.maxVisits === null || r.minVisits <= r.maxVisits, {
    message: 'The most visits is below the fewest',
    path: ['maxVisits'],
  })
  .refine(
    (r) =>
      r.minSpentMinor === null || r.maxSpentMinor === null || r.minSpentMinor <= r.maxSpentMinor,
    { message: 'The most spent is below the least', path: ['maxSpentMinor'] },
  )
  .refine((r) => (r.lastVisit === 'within' || r.lastVisit === 'not_within') === !!r.lastVisitDays, {
    message: 'Say how many days ago the last visit was',
    path: ['lastVisitDays'],
  })
  .refine(
    (r) =>
      r.minVisits !== null ||
      r.maxVisits !== null ||
      r.minSpentMinor !== null ||
      r.maxSpentMinor !== null ||
      r.lastVisit !== 'any',
    { message: 'Choose at least one rule: visits, spending or the last visit' },
  );
export type SegmentRules = z.infer<typeof segmentRulesSchema>;

export const NO_RULES: SegmentRules = {
  periodDays: null,
  minVisits: null,
  maxVisits: null,
  minSpentMinor: null,
  maxSpentMinor: null,
  lastVisit: 'any',
  lastVisitDays: null,
};

/** Groups to start from; saved like any other. */
export const SEGMENT_IDEAS: readonly { name: string; rules: SegmentRules }[] = [
  { name: 'Regulars', rules: { ...NO_RULES, periodDays: 90, minVisits: 4 } },
  { name: 'Big spenders', rules: { ...NO_RULES, periodDays: 365, minSpentMinor: 50_000 } },
  {
    name: 'Not seen for 60 days',
    rules: { ...NO_RULES, minVisits: 1, lastVisit: 'not_within', lastVisitDays: 60 },
  },
];

/** What decides whether somebody is in a segment. */
export interface SegmentFacts {
  /** The day they were added. */
  since: string;
  /** In the segment's period. */
  visits: number;
  spentMinor: number;
  /** Ever. */
  lastVisitOn: string | null;
}

const daysBefore = (today: string, n: number): string =>
  new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

/** The first day of the last `n` days, today included. */
export const periodStart = (today: string, n: number): string => daysBefore(today, n - 1);

export function inSegment(r: SegmentRules, f: SegmentFacts, today: string): boolean {
  if (r.minVisits !== null && f.visits < r.minVisits) return false;
  if (r.maxVisits !== null && f.visits > r.maxVisits) return false;
  if (r.minSpentMinor !== null && f.spentMinor < r.minSpentMinor) return false;
  if (r.maxSpentMinor !== null && f.spentMinor > r.maxSpentMinor) return false;
  if (r.lastVisit === 'never') return f.lastVisitOn === null;
  if (r.lastVisit === 'any') return true;
  const from = periodStart(today, r.lastVisitDays!);
  if (r.lastVisit === 'within') return f.lastVisitOn !== null && f.lastVisitOn >= from;
  // Somebody who never came counts from the day they were added, as in the customer list.
  return (f.lastVisitOn ?? f.since) < from;
}

/** "4 or more visits in the last 90 days · last visit over 60 days ago" */
export function segmentText(r: SegmentRules): string {
  const range = (
    min: number | null,
    max: number | null,
    show: (n: number) => string,
    unit: (n: number) => string,
    atMost: string,
  ) =>
    min !== null && max !== null
      ? min === max
        ? `${show(min)}${unit(min)}`
        : `${show(min)} to ${show(max)}${unit(max)}`
      : min !== null
        ? `${show(min)} or more${unit(2)}`
        : max === 0
          ? `${show(0)}${unit(0)}`
          : `${show(max!)} or ${atMost}${unit(2)}`;
  const parts: string[] = [];
  if (r.minVisits !== null || r.maxVisits !== null)
    parts.push(
      range(r.minVisits, r.maxVisits, String, (n) => (n === 1 ? ' visit' : ' visits'), 'fewer'),
    );
  if (r.minSpentMinor !== null || r.maxSpentMinor !== null)
    parts.push(
      `spent ${range(
        r.minSpentMinor,
        r.maxSpentMinor,
        (n) => formatMinor(n),
        () => '',
        'less',
      )}`,
    );
  let text = parts.join(' and ');
  if (text && r.periodDays) text += ` in the last ${r.periodDays} days`;
  const last = {
    any: '',
    never: 'never came',
    within: `last visit in the last ${r.lastVisitDays} days`,
    not_within: `not seen for ${r.lastVisitDays} days`,
  }[r.lastVisit];
  text = [text, last].filter(Boolean).join(' · ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export const segmentInputSchema = z.object({
  name: z.string().trim().min(1).max(60),
  rules: segmentRulesSchema,
});
export type SegmentInput = z.infer<typeof segmentInputSchema>;

const segmentHead = {
  id: uuidSchema,
  businessId: uuidSchema,
  name: z.string(),
  rules: segmentRulesSchema,
  updatedByName: z.string(),
  /** How many are in it now, and how many of them agreed to get offers. */
  customers: z.number().int(),
  offersOk: z.number().int(),
};

export const segmentsSchema = z.object({
  businessId: uuidSchema,
  segments: z.array(z.object(segmentHead)),
  /** Saved groups are everybody's: changing one needs access to the whole business. */
  canEdit: z.boolean(),
});
export type Segments = z.infer<typeof segmentsSchema>;

export const segmentRowSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  isCompany: z.boolean(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  since: day,
  /** In the segment's period. */
  visits: z.number().int(),
  spentMinor: z.number().int(),
  lastVisitOn: day.nullable(),
  /** The day they agreed to get offers by e-mail; null = they did not. */
  offersOkOn: day.nullable(),
});
export type SegmentRow = z.infer<typeof segmentRowSchema>;

export const segmentSchema = z.object({
  ...segmentHead,
  canEdit: z.boolean(),
  today: day,
  visits: z.number().int(),
  spentMinor: z.number().int(),
  /** How many the "agreed" filter and the search leave; `rows` stops at `CUSTOMERS_SHOWN` unless all are asked for. */
  found: z.number().int(),
  rows: z.array(segmentRowSchema),
});
export type Segment = z.infer<typeof segmentSchema>;

export const segmentQuerySchema = z.object({
  /** Only those who agreed to get offers. */
  agreed: z.literal('1').optional(),
  q: z.string().trim().max(80).optional(),
  all: z.literal('1').optional(),
});

export function segmentTables(s: Pick<Segment, 'rows' | 'name'>): ReportTable[] {
  return [
    {
      title: s.name,
      head: [
        'Customer',
        'Company',
        'Phone',
        'E-mail',
        'Agreed to offers by e-mail',
        'Agreed on',
        'Since',
        'Visits',
        'Spent before tax',
        'Last visit',
      ],
      rows: [
        ...s.rows.map((r) =>
          rowOf(
            r.name,
            r.isCompany ? 'Yes' : '',
            r.phone ?? '',
            r.email ?? '',
            r.offersOkOn ? 'Yes' : 'No',
            r.offersOkOn ? dayCell(r.offersOkOn) : '',
            dayCell(r.since),
            numberCell(r.visits),
            moneyCell(r.spentMinor),
            r.lastVisitOn ? dayCell(r.lastVisitOn) : '',
          ),
        ),
        filesTotal(
          'Total',
          '',
          '',
          '',
          '',
          '',
          '',
          numberCell(s.rows.reduce((n, r) => n + r.visits, 0)),
          moneyCell(s.rows.reduce((n, r) => n + r.spentMinor, 0)),
          '',
        ),
      ],
    },
  ];
}
