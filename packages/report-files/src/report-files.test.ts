import {
  dayCell,
  filesTotal,
  moneyCell,
  numberCell,
  rowOf,
  timeCell,
  type ReportTable,
} from '@tably/domain';
import { strFromU8, unzipSync, unzlibSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { reportFile, type ReportDocument } from './index';
import { columnName, sheetNames, xmlText } from './xlsx';

const doc = (tables: ReportTable[], over: Partial<ReportDocument> = {}): ReportDocument => ({
  title: 'Payments',
  business: 'Café Zoë & Søn',
  location: 'Łódź',
  period: 'Dec 1, 2026 to Dec 24, 2026',
  timezone: 'America/New_York',
  tables,
  ...over,
});
const main: ReportTable = {
  title: 'Payments',
  head: ['Day', 'Taken at', 'Staff', 'Amount', 'Orders'],
  rows: [
    rowOf(
      dayCell('2026-12-24'),
      timeCell('2026-12-25T01:30:00.000Z'),
      'Zoë Müller',
      moneyCell(-1234),
      numberCell(3),
    ),
    rowOf(dayCell('2026-12-24'), '', '=1+1', moneyCell(5), ''),
    filesTotal('Total', '', '', moneyCell(-1229), numberCell(3)),
  ],
};

const book = async (d: ReportDocument) => {
  const files = unzipSync((await reportFile('xlsx', d)).body as Uint8Array);
  return (name: string) => strFromU8(files[name]!);
};
/** The value of a cell, and the format of its style. */
const cellOf = (sheet: string, styles: string, ref: string) => {
  const [, style, type, inside] = new RegExp(
    `<c r="${ref}" s="(\\d+)"(?: t="(\\w+)")?>(.*?)</c>`,
  ).exec(sheet)!;
  const xf = /<cellXfs.*?<\/cellXfs>/.exec(styles)![0].match(/<xf /g)
    ? [...styles.matchAll(/<cellXfs[^>]*>(.*?)<\/cellXfs>/g)][0]![1]!.match(/<xf [^>]*>/g)![
        Number(style)
      ]!
    : '';
  const id = /numFmtId="(\d+)"/.exec(xf)![1];
  return {
    type: type ?? 'n',
    value: inside!.replace(/<[^>]+>/g, ''),
    quoted: xf.includes('quotePrefix="1"'),
    format: new RegExp(`numFmtId="${id}" formatCode="([^"]+)"`).exec(styles)?.[1],
  };
};

describe('Excel', () => {
  it('writes real numbers and dates, and typed text only as text', async () => {
    const file = await book(doc([main]));
    const sheet = file('xl/worksheets/sheet1.xml');
    const at = (ref: string) => cellOf(sheet, file('xl/styles.xml'), ref);
    // Title, business and location, days, an empty row, then the head: the first row is 6.
    expect(at('A2').value).toBe('Café Zoë &amp; Søn · Łódź');
    expect(at('A5').value).toBe('Day');
    expect(at('A6')).toMatchObject({ type: 'n', value: '46380', format: 'mmm d, yyyy' });
    // 8:30 in the evening in New York, the day before in UTC's eyes.
    expect(Number(at('B6').value)).toBeCloseTo(46380 + 20.5 / 24, 8);
    expect(at('C6')).toMatchObject({ type: 'inlineStr', value: 'Zoë Müller', quoted: false });
    expect(at('D6')).toMatchObject({ type: 'n', value: '-12.34' });
    expect(at('D6').format).toContain('#,##0.00');
    expect(at('E6')).toMatchObject({ type: 'n', value: '3', format: '#,##0' });
    expect(at('C7')).toMatchObject({ type: 'inlineStr', value: '=1+1', quoted: true });
    expect(at('D8')).toMatchObject({ type: 'n', value: '-12.29' });
    expect(sheet).not.toContain('<f');
  });

  it('names sheets and columns as Excel allows, and keeps only what XML allows', () => {
    expect(sheetNames(['By day', 'By day', "'a/b*[c]'", 'x'.repeat(40), ''])).toEqual([
      'By day',
      'By day 2',
      'a b  c',
      'x'.repeat(31),
      'Sheet',
    ]);
    expect([0, 25, 26, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'ZZ', 'AAA']);
    expect(xmlText('a\u0000<b>&\uD800 _x0041_')).toBe('a&lt;b&gt;&amp;\uFFFD _x005F_x0041_');
    expect(xmlText('y'.repeat(40_000))).toHaveLength(32_767);
  });
});

/** Every page's content, and the glyph → character maps of its fonts, enough to read the text back. */
function pdfText(body: Uint8Array): { pages: string[]; images: number } {
  const raw = Buffer.from(body).toString('latin1');
  const streams = [...raw.matchAll(/stream\r?\n/g)].map((m) => {
    const start = m.index + m[0].length;
    const bytes = body.subarray(start, raw.indexOf('endstream', start));
    try {
      return strFromU8(unzlibSync(bytes), true);
    } catch {
      return '';
    }
  });
  // One font's text is enough to tell what is on the page: both maps are tried.
  const maps = streams
    .filter((s) => s.includes('beginbfrange') || s.includes('beginbfchar'))
    .map((s) => {
      const map = new Map<string, string>();
      for (const m of s.matchAll(/<([0-9a-f]{4})> <([0-9a-f]{4})> \[(.*?)\]/gis)) {
        let n = parseInt(m[1]!, 16);
        for (const c of m[3]!.matchAll(/<([0-9a-f]+)>/gi))
          map.set(
            (n++).toString(16).padStart(4, '0'),
            Buffer.from(c[1]!, 'hex').swap16().toString('utf16le'),
          );
      }
      return map;
    });
  const pages = streams
    .filter((s) => /\bTJ\b/.test(s))
    .map((s) =>
      maps
        .map((map) =>
          [...s.matchAll(/\[(.*?)\] TJ/gs)]
            .map((line) =>
              [...line[1]!.matchAll(/<([0-9a-f]+)>/gi)]
                .flatMap((h) => h[1]!.match(/.{4}/g) ?? [])
                .map((g) => map.get(g.toLowerCase()) ?? '')
                .join(''),
            )
            .join('\n'),
        )
        .join('\n'),
    );
  return { pages, images: (raw.match(/\/Subtype \/Image/g) ?? []).length };
}

const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

describe('PDF', () => {
  it('has the names, days, amounts and totals, with accents, and the logo', async () => {
    const { body, contentType } = await reportFile(
      'pdf',
      doc([main], { filters: ['Kind: Refunds'], logo: Buffer.from(PIXEL, 'base64') }),
    );
    expect(contentType).toBe('application/pdf');
    const { pages, images } = pdfText(body as Uint8Array);
    expect(pages).toHaveLength(1);
    const page = pages[0]!.replaceAll('\u00A0', ' ');
    for (const text of [
      'Café Zoë & Søn',
      'Payments',
      'Łódź · Dec 1, 2026 to Dec 24, 2026',
      'Kind: Refunds',
      'Zoë Müller',
      '=1+1',
      '−$12.34',
      'Dec 24, 2026, 8:30 PM',
      'Total',
      '−$12.29',
      'Page 1 of 1',
    ])
      expect(page).toContain(text);
    expect(images).toBeGreaterThan(0);
  });

  it('runs over many pages, each with the table head and its number', async () => {
    const rows = Array.from({ length: 1_500 }, (_, i) =>
      rowOf(dayCell('2026-12-24'), '', `Guest ${i} `.repeat(1 + (i % 9)), moneyCell(i), ''),
    );
    const { body } = await reportFile('pdf', doc([{ ...main, rows }]));
    const { pages } = pdfText(body as Uint8Array);
    expect(pages.length).toBeGreaterThan(20);
    pages.forEach((p, i) => {
      expect(p).toContain('Amount');
      expect(p).toContain(`Page ${i + 1} of ${pages.length}`);
    });
    // Print is this file: the first and the last row, whose report it is and for which days.
    expect(pages[0]).toContain('Café Zoë & Søn');
    expect(pages[0]!.replaceAll('\u00A0', ' ')).toContain('Dec 1, 2026 to Dec 24, 2026');
    expect(pages.at(-1)).toContain('Guest 1499');
    const all = pages.join('\n');
    expect(all).toContain('Guest 0');
    expect(all).toContain('$14.99');
    // Reading 1,500 rows back out of the file takes a busy CI machine longer than the default 5 s.
  }, 30_000);

  it('survives an unreadable logo, no rows and a word wider than the page', async () => {
    const { body } = await reportFile(
      'pdf',
      doc(
        [
          { ...main, rows: [] },
          { ...main, rows: [rowOf('W'.repeat(9_000))] },
        ],
        { logo: Buffer.from('not a picture') },
      ),
    );
    expect(pdfText(body as Uint8Array).pages.join('')).toContain('Nothing to show.');
  });
});
