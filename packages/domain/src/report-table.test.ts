import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  csvRows,
  looksLikeFormula,
  moneyCell,
  numberCell,
  rawCsv,
  reportCsv,
  rowOf,
  filesTotal,
  type ReportTable,
} from './report-table';

const table = (over: Partial<ReportTable>): ReportTable => ({
  title: 'T',
  head: ['Name', 'Amount'],
  rows: [],
  ...over,
});

describe('report CSV', () => {
  it('separates tables with an empty row and leaves out what only the other files have', () => {
    expect(
      csvRows([
        table({ rows: [rowOf('Soup', moneyCell(-500)), filesTotal('Total', moneyCell(-500))] }),
        table({ only: 'files', rows: [rowOf('x', 'y')] }),
        table({ head: [], rows: [rowOf('Orders', numberCell(3))] }),
      ]),
    ).toEqual([['Name', 'Amount'], ['Soup', '-5.00'], [], ['Orders', '3']]);
  });

  it('never lets typed text run as a formula, and leaves negative amounts alone', () => {
    const typed = ['=HYPERLINK("http://x")', '+1', '-1', '@SUM(A1)', '\t=1', '\r=1', ' =1', '＝1'];
    for (const text of typed) {
      const [, [cell] = []] = csvRows([table({ rows: [rowOf(text, moneyCell(-1))] })]);
      expect(cell).toBe(`'${text}`);
    }
    // A column named after a location, too.
    expect(csvRows([table({ head: ['=1+1'] })])[0]).toEqual(["'=1+1"]);
    expect(csvRows([table({ rows: [rowOf('Jalapeño – 5% off', moneyCell(-1))] })])[1]).toEqual([
      'Jalapeño – 5% off',
      '-0.01',
    ]);
    // The file for QuickBooks keeps its text as it is.
    expect(rawCsv([['-a', 'b,"c"']])).toBe('\uFEFF-a,"b,""c"""\r\n');
  });

  it('property: no text cell of a file starts like a formula', () => {
    fc.assert(
      fc.property(fc.string(), (text) => {
        const cell = csvRows([table({ rows: [rowOf(text)] })])[1]![0]!;
        expect(looksLikeFormula(cell)).toBe(false);
      }),
    );
    expect(reportCsv([table({})]).startsWith('\uFEFF')).toBe(true);
  });
});
