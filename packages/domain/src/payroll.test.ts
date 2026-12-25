import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  guessColumn,
  parseCsv,
  parseMoneyCell,
  PLAIN_PAYROLL_COLUMNS,
  plainPayrollRows,
  readPayrollResults,
} from './payroll';

const MARCO = '01900000-0000-7000-8000-0000000000a1';
const SAM = '01900000-0000-7000-8000-0000000000a2';
const people = [
  { membershipId: MARCO, name: 'Marco Rossi' },
  { membershipId: SAM, name: 'Sam Okafor' },
];

describe('payroll files', () => {
  it('reads CSV with quotes, doubled quotes, CRLF and a BOM, and round-trips any cells', () => {
    expect(parseCsv('\uFEFFa,"b, c","say ""hi"""\r\n1,2,3\r\n\r\n')).toEqual([
      ['a', 'b, c', 'say "hi"'],
      ['1', '2', '3'],
    ]);
    const cell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    fc.assert(
      fc.property(
        fc.array(fc.array(fc.string({ minLength: 1 }), { minLength: 1, maxLength: 4 }), {
          minLength: 1,
          maxLength: 4,
        }),
        (rows) => {
          const kept = rows.filter((r) => r.some((c) => c.trim() !== ''));
          const text = rows.map((r) => r.map(cell).join(',')).join('\r\n');
          expect(parseCsv(text)).toEqual(kept);
        },
      ),
    );
  });

  it('reads money cells as cents', () => {
    expect(parseMoneyCell('$1,079.69')).toBe(107_969);
    expect(parseMoneyCell('906.2')).toBe(90_620);
    expect(parseMoneyCell('12')).toBe(1_200);
    expect(parseMoneyCell('(12.00)')).toBe(-1_200);
    expect(parseMoneyCell('')).toBe(0);
    expect(parseMoneyCell('12.345')).toBeNull();
    expect(parseMoneyCell('abc')).toBeNull();
  });

  it('writes the plain CSV in its columns, one row per person and location', () => {
    const rows = plainPayrollRows([
      {
        membershipId: MARCO,
        name: 'Marco Rossi',
        locationId: MARCO,
        locationName: 'Camden High St',
        regularSeconds: 288_000,
        overtimeSeconds: 15_300,
        ptoSeconds: 28_800,
        sickSeconds: 0,
        unpaidSeconds: 0,
        grossEstimateMinor: 107_969,
        cardTipsMinor: 161_250,
        cashTipsMinor: 4_000,
      },
    ]);
    expect(rows[0]).toHaveLength(PLAIN_PAYROLL_COLUMNS.length);
    expect(rows[0]).toEqual([
      'Marco Rossi',
      MARCO,
      'Camden High St',
      '80.00',
      '4.25',
      '8.00',
      '0.00',
      '0.00',
      '1612.50',
      '40.00',
      '1079.69',
    ]);
  });

  it('maps a provider file to results by Tably ID or name, and says what it could not read', () => {
    const [headers, ...rows] = parseCsv(
      [
        'Employee,Gross Pay,Tips,Employee Taxes,Net Pay,Employer Taxes',
        'Marco Rossi,"$1,079.69",1612.50,300.00,"2,392.19",90.00',
        `${SAM},500,0,50,450,40`,
        'Nobody Here,1,0,0,1,0',
        'Sam Okafor,1,0,0,1,0',
      ].join('\n'),
    );
    const mapping = Object.fromEntries(
      (
        [
          'employee',
          'grossMinor',
          'tipsMinor',
          'employeeTaxesMinor',
          'netMinor',
          'employerTaxesMinor',
        ] as const
      ).map((f) => [f, guessColumn(headers!, f)]),
    );
    expect(mapping).toEqual({
      employee: 0,
      grossMinor: 1,
      tipsMinor: 2,
      employeeTaxesMinor: 3,
      netMinor: 4,
      employerTaxesMinor: 5,
    });
    const { results, problems } = readPayrollResults(rows, mapping, people);
    expect(results).toEqual([
      {
        membershipId: MARCO,
        grossMinor: 107_969,
        tipsMinor: 161_250,
        employeeTaxesMinor: 30_000,
        deductionsMinor: 0,
        netMinor: 239_219,
        employerTaxesMinor: 9_000,
        employerBenefitsMinor: 0,
      },
      {
        membershipId: SAM,
        grossMinor: 50_000,
        tipsMinor: 0,
        employeeTaxesMinor: 5_000,
        deductionsMinor: 0,
        netMinor: 45_000,
        employerTaxesMinor: 4_000,
        employerBenefitsMinor: 0,
      },
    ]);
    expect(problems).toEqual([
      'Row 4: nobody called "Nobody Here" in this pay run',
      'Row 5: Sam Okafor appears twice',
    ]);
    expect(readPayrollResults(rows, { employee: 0 }, people).problems[0]).toMatch(/Gross pay/);
  });
});
