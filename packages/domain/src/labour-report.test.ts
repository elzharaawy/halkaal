import { describe, expect, it } from 'vitest';
import {
  daysInclusive,
  employedDays,
  labourTables,
  salaryForDays,
  salesPerLabourHour,
  type LabourReport,
} from './labour-report';
import { csvRows } from './report-table';

describe('labour report maths', () => {
  it('counts days with both ends', () => {
    expect(daysInclusive('2026-12-15', '2026-12-21')).toBe(7);
    expect(daysInclusive('2026-12-21', '2026-12-21')).toBe(1);
    expect(daysInclusive('2026-12-22', '2026-12-21')).toBe(0);
  });

  it("spreads a yearly salary over the days, half-even, a year's days adding up to it", () => {
    expect(salaryForDays(5_200_000, 7)).toBe(99_726); // 52,000 × 7 / 365 = 997.260…
    expect(salaryForDays(365, 1)).toBe(1);
    expect(salaryForDays(73, 2)).toBe(0); // 0.4
    expect(salaryForDays(1, 365)).toBe(1);
    expect(salaryForDays(5_200_000, 365)).toBe(5_200_000);
    expect(salaryForDays(5_200_000, 0)).toBe(0);
    // 365 is odd, so a share is never exactly half a cent: nearest cent always.
    expect(salaryForDays(183, 1)).toBe(1); // 0.501…
    expect(salaryForDays(182, 1)).toBe(0); // 0.498…
  });

  it('counts only the days someone was employed', () => {
    const range = { from: '2026-12-01', to: '2026-12-31' };
    expect(employedDays(range, { startedOn: null, endedOn: null })).toBe(31);
    expect(employedDays(range, { startedOn: '2026-12-15', endedOn: null })).toBe(17);
    expect(employedDays(range, { startedOn: '2025-01-01', endedOn: '2026-12-10' })).toBe(10);
    expect(employedDays(range, { startedOn: '2027-01-02', endedOn: null })).toBe(0);
  });

  it('gives net sales per labour hour, none without hours', () => {
    expect(salesPerLabourHour(3_348_020, 398.25 * 3600)).toBe(8_407);
    expect(salesPerLabourHour(1_000, 0)).toBeNull();
    expect(salesPerLabourHour(5, 7_200)).toBe(2); // 2.5 → 2
    expect(salesPerLabourHour(7, 7_200)).toBe(4); // 3.5 → 4
  });

  it('writes CSV rows by job role, salaried and the total', () => {
    const r: LabourReport = {
      businessId: '01900000-0000-7000-8000-000000000001',
      from: '2026-12-15',
      to: '2026-12-21',
      locations: [],
      costBasis: 'pay_rates',
      totals: {
        seconds: 9 * 3600,
        overtimeSeconds: 3600,
        unpricedSeconds: 0,
        hourlyCostMinor: 12_000,
        salariedCostMinor: 5_000,
        costMinor: 17_000,
        rotaSeconds: 8 * 3600,
        netSalesMinor: 100_000,
        labourPpm: 170_000,
        salesPerLabourHourMinor: 11_111,
        targetPpm: 300_000,
      },
      byRole: [
        {
          jobRoleId: null,
          name: 'Server',
          seconds: 9 * 3600,
          overtimeSeconds: 3600,
          unpricedSeconds: 0,
          costMinor: 12_000,
          salesPpm: 120_000,
          rotaSeconds: 8 * 3600,
        },
      ],
      salaried: { people: 1, costMinor: 5_000, salesPpm: 50_000 },
      byDay: [],
      byLocation: [],
    };
    const rows = csvRows(labourTables(r));
    expect(rows[1]).toEqual(['Server', '9.00', '1.00', '120.00', '12.0', '8.00', '1.00']);
    expect(rows[2]).toEqual(['Salaried', '', '', '50.00', '5.0', '', '']);
    expect(rows[3]).toEqual(['Total', '9.00', '1.00', '170.00', '17.0', '8.00', '1.00']);
    expect(rows.at(-1)).toEqual(['Cost basis', 'Pay rates']);
  });
});
