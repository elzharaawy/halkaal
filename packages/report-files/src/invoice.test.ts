import type { Invoice } from '@tably/domain';
import { mkdirSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { invoicePdf } from './index';
import { pdfText } from './pdf-text';

const line = {
  id: 'l1',
  description: 'Lunch box',
  accountId: 'a',
  accountName: '4020 Catering and invoices',
  qtyMilli: 40_000,
  unitPriceMinor: 1_800,
  discountPpm: null,
  discountMinor: 0,
  taxCategoryId: 't',
  taxName: 'Sales tax',
  taxRatePpm: 88_750,
  netMinor: 72_000,
  taxMinor: 6_390,
  totalMinor: 78_390,
  creditedQtyMilli: 5_000,
  creditedNetMinor: 9_000,
  creditedTaxMinor: 799,
};
const note = {
  id: 'c1',
  number: 'CN-000003',
  day: '2027-01-15',
  reason: 'Not delivered',
  netMinor: 9_000,
  taxMinor: 799,
  totalMinor: 9_799,
  lines: [
    { lineId: 'l1', description: 'Lunch box', qtyMilli: 5_000, netMinor: 9_000, taxMinor: 799 },
  ],
  byName: 'Alex Morgan',
  at: '2027-01-15T15:00:00.000Z',
  entry: null,
};
const invoice = (over: Partial<Invoice> = {}): Invoice => ({
  id: 'i1',
  kind: 'sale',
  status: 'issued',
  state: 'to_pay',
  number: 'INV-000014',
  day: '2027-01-14',
  dueOn: '2027-02-13',
  daysLate: 0,
  netMinor: 97_000,
  taxMinor: 6_390,
  totalMinor: 103_390,
  creditedMinor: 9_799,
  leftMinor: 93_591,
  businessId: 'b',
  version: 3,
  today: '2027-01-15',
  customer: { id: null, name: 'Deleted customer', email: null },
  location: { id: 'v', name: 'Camden High St' },
  theirOrderNo: 'PO-2231',
  dueDays: null,
  note: 'Team lunch, January 14',
  noTax: false,
  exempt: null,
  printed: {
    seller: {
      name: 'Nonna’s Kitchen',
      legalName: 'Nonna’s Kitchen LLC',
      address: '4 Camden High St\nNew York, NY 10001',
      taxNumber: '00-0000000',
    },
    customer: {
      name: 'Bright Dental',
      address: '12 Market Street\nBrooklyn, NY 11201',
      taxNumber: null,
    },
    howToPay:
      'By bank to Nonna’s Kitchen LLC, Harbor Bank,\nrouting 000000000, account 0000000000.',
  },
  taxes: [{ name: 'Sales tax', ratePpm: 88_750, netMinor: 72_000, taxMinor: 6_390 }],
  lines: [
    line,
    {
      ...line,
      id: 'l2',
      description: 'Upstairs room, one day',
      qtyMilli: 1_000,
      unitPriceMinor: 25_000,
      taxName: null,
      taxCategoryId: null,
      taxRatePpm: 0,
      netMinor: 25_000,
      taxMinor: 0,
      totalMinor: 25_000,
      creditedQtyMilli: 0,
      creditedNetMinor: 0,
      creditedTaxMinor: 0,
    },
  ],
  bills: [],
  creditNotes: [note],
  paidMinor: 0,
  payments: [],
  entry: null,
  createdBy: { byName: 'Ana Costa', at: '2027-01-14T15:00:00.000Z' },
  updatedByName: 'Ana Costa',
  issued: { byName: 'Ana Costa', at: '2027-01-14T16:00:00.000Z' },
  closed: null,
  mails: [],
  emailConfigured: false,
  account: null,
  nextNumber: 'INV-000015',
  quotation: null,
  changedRates: [],
  owedOn: null,
  taxOn: null,
  ...over,
});
/** As a person reads it; kept to look at when INVOICE_SHOTS names a folder. */
const read = async (name: string, ...args: Parameters<typeof invoicePdf>) => {
  const file = await invoicePdf(...args);
  const dir = process.env.INVOICE_SHOTS;
  if (dir) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}/${name}.pdf`, file);
  }
  return pdfText(file).pages.map((p) => p.replaceAll('\u00A0', ' '));
};

describe('an invoice on paper', () => {
  it('has who, what, the tax per rate, the total and how to pay', async () => {
    const [page] = await read('invoice', invoice());
    for (const text of [
      'INV-000014',
      'Jan 14, 2027',
      'Feb 13, 2027',
      'PO-2231',
      'Nonna’s Kitchen LLC',
      // As printed when it was issued, also once the customer is deleted.
      'Bright Dental',
      'Brooklyn, NY 11201',
      'Lunch box',
      '$720.00',
      'Sales tax 8.875% on $720.00',
      '$63.90',
      '$1,033.90',
      'routing 000000000',
      'Team lunch',
    ])
      expect(page).toContain(text);
    expect(page).not.toContain('Deleted customer');
    // A later credit note is a paper of its own.
    expect(page).not.toContain('CN-000003');
  });

  it('is the same file each time', async () => {
    const [a, b] = [await invoicePdf(invoice()), await invoicePdf(invoice())];
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });

  it('says why there is no sales tax', async () => {
    const [page] = await read(
      'exempt',
      invoice({
        noTax: true,
        taxes: [],
        taxMinor: 0,
        totalMinor: 97_000,
        exempt: { reason: 'School', certificate: 'EX-4471' },
      }),
    );
    expect(page).toContain('No sales tax');
    expect(page).toContain('School, certificate EX-4471');
  });

  it('a credit note names its invoice and gives back what it says', async () => {
    const [page] = await read('credit-note', invoice(), { creditNote: note });
    for (const text of ['CN-000003', 'INV-000014', 'Not delivered', '$97.99', '$90.00', '$7.99'])
      expect(page).toContain(text);
    expect(page).not.toContain('$1,033.90');
  });

  it('lists the bills it is for', async () => {
    const [page] = await read(
      'bills',
      invoice({
        kind: 'bills',
        state: 'document',
        lines: [],
        creditNotes: [],
        bills: [
          {
            orderId: 'o1',
            orderNumber: 214,
            day: '2027-01-04',
            locationName: 'Camden High St',
            dueOn: '2027-02-03',
            netMinor: 97_000,
            taxMinor: 6_390,
            totalMinor: 103_390,
            leftMinor: 0,
          },
        ],
      }),
    );
    expect(page).toContain('Bill #214');
    expect(page).toContain('due Feb 3, 2027');
  });

  it('goes over as many pages as it needs, each with its number', async () => {
    const many = Array.from({ length: 90 }, (_, n) => ({
      ...line,
      id: `l${n}`,
      description: `Tray ${n} ${'with a long name '.repeat(n % 6)}`,
    }));
    const pages = await read('long', invoice({ lines: many }));
    expect(pages.length).toBeGreaterThan(2);
    pages.forEach((p, n) => {
      expect(p).toContain('INV-000014');
      expect(p).toContain(`Page ${n + 1} of ${pages.length}`);
    });
    expect(pages.join('')).toContain('Tray 89');
    expect(pages.at(-1)).toContain('$1,033.90');
  });

  it('a draft has none', async () => {
    await expect(invoicePdf(invoice({ printed: null }))).rejects.toThrow('A draft has no paper');
  });
});
