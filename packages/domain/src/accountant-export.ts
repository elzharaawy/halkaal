import { journalSourceLabel } from './finance';
import type { ExportLine } from './month-end';
import {
  csvAmount,
  dayCell,
  filesTotal,
  moneyCell,
  rowOf,
  sideCell,
  type ReportTable,
} from './report-table';

/*
 * The accountant's files (phase 5 slice 8). QuickBooks Online imports journal entries from a CSV; a month of single
 * sales would be thousands of entries, so each day and location becomes one journal with a line per account. The plain
 * CSV lists every line of every entry, for any other software. Accounts go by name: Intuit says to turn account numbers
 * off while importing (https://quickbooks.intuit.com/learn-support, "Import journal entries in QuickBooks Online").
 */

/** Rows in one file: a longer month comes in parts. A careful size; Intuit's guide does not state a limit. */
export const QUICKBOOKS_MAX_ROWS = 1_000;

/** QuickBooks wants a vendor on every accounts payable line: this one, which has to exist there. */
export const QUICKBOOKS_PAYABLE_NAME = 'Tably suppliers';
const PAYABLE_CODE = '2300';

const HEADER = [
  'Journal No',
  'Journal Date',
  'Memo',
  'Account Name',
  'Debits',
  'Credits',
  'Description',
  'Name',
  'Location',
  'Currency',
];

/** "11/30/2026" */
const usDate = (d: string) => `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}`;

/**
 * The month as QuickBooks Online journals: one per day and location, one line per account (its net for the day), each
 * balanced because every entry in it is. Days whose accounts all come to zero are left out. Split into files of at most
 * `maxRows` rows that never cut a journal in two; each file has the header.
 */
export function quickBooksFiles(
  lines: readonly ExportLine[],
  currency = 'USD',
  maxRows = QUICKBOOKS_MAX_ROWS,
): string[][][] {
  const journals = new Map<string, Map<string, { name: string; net: number }>>();
  for (const l of lines) {
    const key = `${l.entryDate}|${l.locationName ?? ''}`;
    const accounts = journals.get(key) ?? new Map<string, { name: string; net: number }>();
    const a = accounts.get(l.code) ?? { name: l.accountName, net: 0 };
    a.net += l.debitMinor - l.creditMinor;
    accounts.set(l.code, a);
    journals.set(key, accounts);
  }
  const files: string[][][] = [];
  let file: string[][] = [];
  const sameDay = new Map<string, number>();
  for (const [key, accounts] of [...journals].sort(([a], [b]) => a.localeCompare(b))) {
    const at = key.indexOf('|');
    const date = key.slice(0, at);
    const location = key.slice(at + 1);
    const rows = [...accounts]
      .filter(([, a]) => a.net !== 0)
      .sort(([a], [b]) => a.localeCompare(b));
    if (rows.length === 0) continue;
    const n = (sameDay.get(date) ?? 0) + 1;
    sameDay.set(date, n);
    // At most 21 characters in QuickBooks.
    const no = `TB-${date.replaceAll('-', '')}-${n}`;
    const memo = `Tably, ${location || 'whole business'}, ${date}`;
    if (file.length > 0 && file.length + rows.length > maxRows) {
      files.push([HEADER, ...file]);
      file = [];
    }
    for (const [code, a] of rows)
      file.push([
        no,
        usDate(date),
        memo,
        a.name,
        a.net > 0 ? csvAmount(a.net) : '',
        a.net < 0 ? csvAmount(-a.net) : '',
        memo,
        code === PAYABLE_CODE ? QUICKBOOKS_PAYABLE_NAME : '',
        location,
        currency,
      ]);
  }
  if (file.length > 0 || files.length === 0) files.push([HEADER, ...file]);
  return files;
}

/** Every line of every entry, in entry order. */
export function journalLineTables(lines: readonly ExportLine[]): ReportTable[] {
  const total = (of: (l: ExportLine) => number) => lines.reduce((n, l) => n + of(l), 0);
  return [
    {
      title: 'Journal lines',
      head: [
        'Entry',
        'Date',
        'Belongs to',
        'Source',
        'Description',
        'Location',
        'Account code',
        'Account',
        'Memo',
        'Debit',
        'Credit',
      ],
      rows: [
        ...lines.map((l) =>
          rowOf(
            l.ref,
            dayCell(l.entryDate),
            l.lateOf ? dayCell(l.lateOf) : '',
            journalSourceLabel(l.sourceType),
            l.description,
            l.locationName ?? '',
            l.code,
            l.accountName,
            l.memo ?? '',
            sideCell(l.debitMinor),
            sideCell(l.creditMinor),
          ),
        ),
        filesTotal(
          'Total',
          ...Array.from({ length: 8 }, () => ''),
          moneyCell(total((l) => l.debitMinor)),
          moneyCell(total((l) => l.creditMinor)),
        ),
      ],
    },
  ];
}
