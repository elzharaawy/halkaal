import { dayCell, moneyCell, rowOf, totalRow, type ReportTable } from '@tably/domain';
import { PRINT_MAX_ROWS } from '@tably/report-files';
import { describe, expect, it, vi } from 'vitest';
import type { Ctx } from './api.server';
import { refuseToPrint, reportDownload } from './report-file.server';

vi.mock('./api.server', () => ({
  apiOrThrow: async () => ({ businessName: 'Harbour', timezone: 'America/New_York', logo: null }),
}));

const table = (rows: number): ReportTable => ({
  title: 'General ledger',
  head: ['Day', 'What', 'Amount'],
  rows: [
    ...Array.from({ length: rows }, (_, i) =>
      rowOf(dayCell('2026-12-24'), `Line ${i}`, moneyCell(i)),
    ),
    totalRow('Total', '', moneyCell(1)),
  ],
});
const get = (query: string, tables: ReportTable[]) =>
  reportDownload(new Request(`http://hq.test/finance/export/ledger?${query}`), {} as Ctx, {
    title: 'General ledger',
    location: 'Whole business',
    period: 'Dec 2026',
    tables,
    businessId: 'b',
    fileName: 'ledger',
  });

describe('Print', () => {
  it('is the PDF, opened in the browser instead of downloaded', async () => {
    const [printed, exported] = [
      await get('format=pdf&print=1', [table(3)]),
      await get('format=pdf', [table(3)]),
    ];
    for (const r of [printed, exported]) {
      expect(r.headers.get('content-type')).toBe('application/pdf');
      expect((await r.text()).startsWith('%PDF')).toBe(true);
    }
    expect(printed.headers.get('content-disposition')).toBe('inline; filename="ledger.pdf"');
    expect(exported.headers.get('content-disposition')).toContain('attachment');
  });

  it('refuses more than 10,000 rows, saying so, and never cuts them', async () => {
    expect(PRINT_MAX_ROWS).toBe(10_000);
    const tooMany = [table(6_000), table(4_001)];
    const refused = await get('account=7&format=pdf&print=1', tooMany);
    expect(refused.status).toBe(422);
    const page = await refused.text();
    expect(page).toContain('This report has 10,001 rows. Print takes up to 10,000');
    expect(page).toContain('choose fewer days, or');
    expect(page).toContain('href="/finance/export/ledger?account=7&amp;format=xlsx"');
    // Excel still takes them all.
    expect((await get('format=xlsx', tooMany)).status).toBe(200);
  });

  it('counts before everything is loaded, and only for Print', () => {
    const ask = (query: string, rows: number) => () =>
      refuseToPrint(new Request(`http://hq.test/x/export?${query}`), rows);
    expect(ask('format=pdf&print=1', 10_000)).not.toThrow();
    expect(ask('format=pdf&print=1', 10_001)).toThrow();
    expect(ask('format=pdf', 10_001)).not.toThrow();
  });
});
