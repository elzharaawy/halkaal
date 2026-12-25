import { rawCsv, type Timesheets } from '@tably/domain';
import { describe, expect, it } from 'vitest';
import { timesheetRows } from './timesheets';

const row = (name: string) => ({
  name,
  shifts: 2,
  rotaSeconds: 36_000,
  regularSeconds: 28_800,
  overtimeSeconds: 0,
  breakSeconds: 1800,
  missedBreaks: 0,
  grossMinor: -500,
  tipsMinor: 1200,
  status: 'ready',
  approved: null,
});
const sheets = (canSeePay: boolean) =>
  ({
    canSeePay,
    rows: [row('Marco Rossi'), row('=HYPERLINK("http://x","y")'), row(' +1'), row('@sum')],
  }) as unknown as Timesheets;

describe('the Timesheets CSV', () => {
  it.each([true, false])('has a heading over every column (pay: %s)', (pay) => {
    const [head, ...rows] = timesheetRows(sheets(pay));
    for (const r of rows) expect(r).toHaveLength(head!.length);
    expect(head!.slice(0, 4)).toEqual(['Staff', 'Shifts', 'Rota hours', 'Regular hours']);
  });

  it('never lets a name run as a formula, and leaves the numbers alone', () => {
    const [, marco, link, plus, at] = timesheetRows(sheets(true));
    expect(marco![0]).toBe('Marco Rossi');
    expect([link![0], plus![0], at![0]]).toEqual([`'=HYPERLINK("http://x","y")`, "' +1", "'@sum"]);
    expect(marco![7]).toBe('-$5.00');
    expect(rawCsv([link!])).toContain(`"'=HYPERLINK(""http://x"",""y"")"`);
  });
});
