import { z } from 'zod';
import { uuidSchema } from './schemas';

/*
 * Pay runs (phase 6 slice 7, docs/phase-6-plan.md): once a pay period is approved, Tably hands its hours, leave and tips
 * to the payroll provider as a file, takes the provider's results back (gross, taxes, deductions, net per person) and
 * posts them to the books. Tably never works out taxes or net pay, and never holds bank details or tax forms.
 */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
const cents = z.number().int().min(0).max(100_000_000);

/** A pay run's steps after the period is approved: file sent to the provider, its results imported, posted. */
export const PAY_RUN_STATUSES = ['exported', 'imported', 'posted', 'reversed'] as const;
export type PayRunStatus = (typeof PAY_RUN_STATUSES)[number];

/**
 * The files a pay run can be sent as. Gusto's hours file is not documented publicly (its template is downloaded from
 * a Gusto account), so it stays off until the template is in hand: `needsTemplate`, and the API answers 409
 * `NEEDS_TEMPLATE`. The plain CSV has Tably's own columns (`PLAIN_PAYROLL_COLUMNS`).
 */
export const PAYROLL_EXPORTS = [
  { key: 'csv', label: 'Plain CSV', enabled: true, needsTemplate: false },
  { key: 'gusto', label: 'Gusto file', enabled: false, needsTemplate: true },
] as const;
export const PAYROLL_EXPORT_KEYS = ['csv', 'gusto'] as const;
export type PayrollExportKey = (typeof PAYROLL_EXPORT_KEYS)[number];

export const PLAIN_PAYROLL_COLUMNS = [
  'Employee',
  'Tably ID',
  'Location',
  'Regular hours',
  'Overtime hours',
  'Paid time off hours',
  'Sick hours',
  'Unpaid leave hours',
  'Card tips',
  'Cash tips',
  'Gross estimate',
] as const;

/** One person at one location in the period: what Tably knows and sends. */
export const payRunLineSchema = z.object({
  membershipId: uuidSchema,
  name: z.string(),
  locationId: uuidSchema,
  locationName: z.string(),
  regularSeconds: z.number().int(),
  overtimeSeconds: z.number().int(),
  ptoSeconds: z.number().int(),
  sickSeconds: z.number().int(),
  unpaidSeconds: z.number().int(),
  /** Tably's estimate at people's rates (null: a job role without a rate). */
  grossEstimateMinor: z.number().int().nullable(),
  /** Card tips go through payroll (they close 2200); cash tips were paid from the drawer and are only reported. */
  cardTipsMinor: z.number().int(),
  cashTipsMinor: z.number().int(),
});
export type PayRunLine = z.infer<typeof payRunLineSchema>;

/** The provider's numbers for one person (in cents). Net = gross + tips - employee taxes - deductions. */
export const payrollResultSchema = z.object({
  membershipId: uuidSchema,
  grossMinor: cents,
  tipsMinor: cents,
  employeeTaxesMinor: cents,
  deductionsMinor: cents,
  netMinor: cents,
  employerTaxesMinor: cents,
  employerBenefitsMinor: cents,
});
export type PayrollResult = z.infer<typeof payrollResultSchema>;

export const payrollImportInputSchema = z.object({
  results: z.array(payrollResultSchema).min(1).max(2000),
  /** The provider pays the taxes over (Gusto does); otherwise the business owes them (2410). */
  taxesRemittedByProvider: z.boolean().default(true),
  /** The file it came from, for the record. */
  fileName: z.string().trim().max(200).nullable().optional(),
});
export type PayrollImportInput = z.infer<typeof payrollImportInputSchema>;

/** The fields an imported file's columns are matched to (HQ's mapping step). */
export const PAYROLL_RESULT_FIELDS = [
  { key: 'employee', label: 'Tably ID or employee name', required: true },
  { key: 'grossMinor', label: 'Gross pay (wages)', required: true },
  { key: 'tipsMinor', label: 'Tips paid', required: false },
  { key: 'employeeTaxesMinor', label: 'Employee taxes', required: true },
  { key: 'deductionsMinor', label: 'Deductions', required: false },
  { key: 'netMinor', label: 'Net pay', required: true },
  { key: 'employerTaxesMinor', label: 'Employer taxes', required: true },
  { key: 'employerBenefitsMinor', label: 'Employer benefits', required: false },
] as const;
export type PayrollResultField = (typeof PAYROLL_RESULT_FIELDS)[number]['key'];

const amounts = z.object({
  grossMinor: z.number().int(),
  tipsMinor: z.number().int(),
  employeeTaxesMinor: z.number().int(),
  deductionsMinor: z.number().int(),
  netMinor: z.number().int(),
  employerTaxesMinor: z.number().int(),
  employerBenefitsMinor: z.number().int(),
});

export const payRunSchema = z.object({
  businessId: uuidSchema,
  period: z.object({
    id: uuidSchema,
    startsOn: day,
    endsOn: day,
    payDate: day,
    status: z.enum(['open', 'approved', 'exported', 'posted']),
  }),
  run: z
    .object({
      id: uuidSchema,
      status: z.enum(PAY_RUN_STATUSES),
      exportedByName: z.string(),
      exportedAt: z.string(),
      importedByName: z.string().nullable(),
      importedAt: z.string().nullable(),
      importFileName: z.string().nullable(),
      taxesRemittedByProvider: z.boolean().nullable(),
      postedByName: z.string().nullable(),
      postedAt: z.string().nullable(),
    })
    .nullable(),
  /** Per person (all locations together); lines carry the locations. */
  people: z.array(
    z.object({
      membershipId: uuidSchema,
      name: z.string(),
      regularSeconds: z.number().int(),
      overtimeSeconds: z.number().int(),
      leaveSeconds: z.number().int(),
      grossEstimateMinor: z.number().int().nullable(),
      cardTipsMinor: z.number().int(),
      cashTipsMinor: z.number().int(),
      result: amounts.nullable(),
      /** Provider gross less Tably's estimate (shown, never changed). */
      differenceMinor: z.number().int().nullable(),
    }),
  ),
  lines: z.array(payRunLineSchema),
  totals: z.object({
    grossEstimateMinor: z.number().int(),
    cardTipsMinor: z.number().int(),
    result: amounts.nullable(),
    bankMinor: z.number().int().nullable(),
  }),
  /** What posting writes, one entry per location (shown before and after). */
  postings: z.array(
    z.object({
      locationId: uuidSchema,
      locationName: z.string(),
      amounts,
      bankMinor: z.number().int(),
      entryId: uuidSchema.nullable(),
      entryNo: z.number().int().nullable(),
    }),
  ),
  exports: z.array(
    z.object({
      key: z.enum(PAYROLL_EXPORT_KEYS),
      label: z.string(),
      enabled: z.boolean(),
      needsTemplate: z.boolean(),
    }),
  ),
  /** Problems that stop the next step (e.g. "Approve the period first"). */
  blockers: z.array(z.string()),
  /**
   * Reversing the posted run: whether this person may (owner or Payroll admin, business-wide), and why it cannot be
   * reversed now (the wages are already matched on a bank statement), else null.
   */
  reversal: z.object({
    allowed: z.boolean(),
    blocker: z.string().nullable(),
  }),
  /** Earlier runs of this period that were reversed, newest first: kept on record, never deleted. */
  reversedRuns: z.array(
    z.object({
      id: uuidSchema,
      postedByName: z.string().nullable(),
      postedAt: z.string().nullable(),
      reversedByName: z.string(),
      reversedAt: z.string(),
      reason: z.string(),
      reversalDate: day,
      entries: z.array(
        z.object({
          entryId: uuidSchema,
          entryNo: z.number().int().nullable(),
          reversalEntryId: uuidSchema.nullable(),
          reversalEntryNo: z.number().int().nullable(),
        }),
      ),
    }),
  ),
});
export type PayRun = z.infer<typeof payRunSchema>;

/** Reverse a posted pay run: a reason, and the day of the reversing entries (default the pay date). */
export const reversePayRunSchema = z.object({
  reason: z.string().trim().min(1).max(200),
  entryDate: day.optional(),
});
export type ReversePayRunInput = z.infer<typeof reversePayRunSchema>;

export const payrollPeriodsSchema = z.object({
  businessId: uuidSchema,
  periods: z.array(
    z.object({
      id: uuidSchema,
      startsOn: day,
      endsOn: day,
      payDate: day,
      status: z.enum(['open', 'approved', 'exported', 'posted']),
      runStatus: z.enum(PAY_RUN_STATUSES).nullable(),
    }),
  ),
});
export type PayrollPeriods = z.infer<typeof payrollPeriodsSchema>;

export const payrollExportSchema = z.object({
  fileName: z.string(),
  columns: z.array(z.string()),
  rows: z.array(z.array(z.string())),
});
export type PayrollExport = z.infer<typeof payrollExportSchema>;

/** Hours with two decimals, as payroll files want them. */
const hrs = (s: number) => (s / 3600).toFixed(2);
const dollars = (m: number | null) => (m === null ? '' : (m / 100).toFixed(2));

/** The plain CSV's rows, one per person and location. */
export function plainPayrollRows(lines: readonly PayRunLine[]): string[][] {
  return [...lines]
    .sort((a, b) => a.name.localeCompare(b.name) || a.locationName.localeCompare(b.locationName))
    .map((l) => [
      l.name,
      l.membershipId,
      l.locationName,
      hrs(l.regularSeconds),
      hrs(l.overtimeSeconds),
      hrs(l.ptoSeconds),
      hrs(l.sickSeconds),
      hrs(l.unpaidSeconds),
      dollars(l.cardTipsMinor),
      dollars(l.cashTipsMinor),
      dollars(l.grossEstimateMinor),
    ]);
}

/** A money cell from a provider's file: "$1,079.69", "1079.69", "(12.00)" for negative; null when unreadable. */
export function parseMoneyCell(text: string): number | null {
  const t = text.trim();
  if (t === '' || t === '-') return 0;
  const negative = /^\(.*\)$/.test(t) || t.startsWith('-');
  const digits = t.replace(/[()$,\s-]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(digits)) return null;
  const [whole, frac = ''] = digits.split('.');
  const minor = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  return negative ? -minor : minor;
}

/** Reads CSV text (quotes, doubled quotes, CRLF, a BOM) into rows of cells. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

/** A column's best guess for a field, from header words; -1 when nothing fits. */
export function guessColumn(headers: readonly string[], field: PayrollResultField): number {
  const words: Record<PayrollResultField, RegExp> = {
    employee: /tably id|employee id|^id$|employee|name/i,
    grossMinor: /gross/i,
    tipsMinor: /tip/i,
    employeeTaxesMinor: /employee.*tax|tax.*employee|ee tax/i,
    deductionsMinor: /deduction/i,
    netMinor: /net/i,
    employerTaxesMinor: /employer.*tax|tax.*employer|er tax/i,
    employerBenefitsMinor: /employer.*(benefit|contribution)|benefit/i,
  };
  return headers.findIndex((h) => words[field].test(h.trim()));
}

export type PayrollMapping = Partial<Record<PayrollResultField, number>>;

/**
 * Turns a provider's file into results with a column mapping: people are found by Tably ID (the plain CSV's second
 * column) or by their name. Returns the results and, per row, what could not be read.
 */
export function readPayrollResults(
  rows: readonly (readonly string[])[],
  mapping: PayrollMapping,
  people: readonly { membershipId: string; name: string }[],
): { results: PayrollResult[]; problems: string[] } {
  const results: PayrollResult[] = [];
  const problems: string[] = [];
  const missing = PAYROLL_RESULT_FIELDS.filter((f) => f.required && mapping[f.key] === undefined);
  if (missing.length)
    return { results, problems: missing.map((f) => `Choose a column for ${f.label}`) };
  const byName = new Map(people.map((p) => [p.name.trim().toLowerCase(), p.membershipId]));
  const ids = new Set(people.map((p) => p.membershipId));
  const seen = new Set<string>();
  rows.forEach((row, i) => {
    const line = i + 2;
    const who = (row[mapping.employee!] ?? '').trim();
    if (!who) return;
    const membershipId = ids.has(who) ? who : byName.get(who.toLowerCase());
    if (!membershipId) {
      problems.push(`Row ${line}: nobody called "${who}" in this pay run`);
      return;
    }
    if (seen.has(membershipId)) {
      problems.push(`Row ${line}: ${who} appears twice`);
      return;
    }
    seen.add(membershipId);
    const read = (key: Exclude<PayrollResultField, 'employee'>) => {
      const col = mapping[key];
      if (col === undefined) return 0;
      const v = parseMoneyCell(row[col] ?? '');
      if (v === null || v < 0) {
        problems.push(`Row ${line}: ${who}'s ${key.replace(/Minor$/, '')} is not an amount`);
        return 0;
      }
      return v;
    };
    results.push({
      membershipId,
      grossMinor: read('grossMinor'),
      tipsMinor: read('tipsMinor'),
      employeeTaxesMinor: read('employeeTaxesMinor'),
      deductionsMinor: read('deductionsMinor'),
      netMinor: read('netMinor'),
      employerTaxesMinor: read('employerTaxesMinor'),
      employerBenefitsMinor: read('employerBenefitsMinor'),
    });
  });
  return { results, problems };
}
