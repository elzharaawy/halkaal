import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  creditNoteNo,
  creditOf,
  inInvoiceFilter,
  invoiceNo,
  invoiceState,
  invoiceTotals,
  newInvoiceSchema,
  partOnAccount,
  paymentsOn,
  workOutInvoiceLine,
} from './invoices';
import { newId } from './ids';

const TAX = 88_750;
const boxes = { qtyMilli: 40_000, unitPriceMinor: 1_800, taxRatePpm: TAX };
const room = { qtyMilli: 1_000, unitPriceMinor: 25_000, taxRatePpm: 0 };

describe('what an invoice comes to', () => {
  it('works out tax per line and adds the lines up', () => {
    expect(invoiceTotals([boxes, room])).toMatchObject({
      netMinor: 97_000,
      taxMinor: 6_390,
      totalMinor: 103_390,
      problem: null,
    });
  });

  it('has no tax for a customer who pays none', () => {
    expect(invoiceTotals([boxes, room], true)).toMatchObject({ taxMinor: 0, totalMinor: 97_000 });
  });

  it('takes a discount off before tax', () => {
    expect(workOutInvoiceLine({ ...boxes, discountPpm: 100_000 })).toMatchObject({
      netMinor: 64_800,
      taxMinor: 5_751,
    });
  });

  it('numbers both papers', () => {
    expect([invoiceNo(14), creditNoteNo(3)]).toEqual(['INV-000014', 'CN-000003']);
  });
});

describe('what a credit note gives back', () => {
  const line = {
    qtyMilli: 40_000,
    netMinor: 72_000,
    taxMinor: 6_390,
    creditedQtyMilli: 0,
    creditedNetMinor: 0,
    creditedTaxMinor: 0,
  };
  it('is the share of the line', () => {
    expect(creditOf(line, 5_000)).toEqual({ netMinor: 9_000, taxMinor: 799 });
  });
  it('is never nothing, less than nothing or more than is left', () => {
    expect(creditOf(line, 0)).toBeNull();
    expect(creditOf(line, -1)).toBeNull();
    expect(creditOf(line, 40_001)).toBeNull();
    expect(creditOf({ ...line, creditedQtyMilli: 39_000 }, 1_001)).toBeNull();
  });
  it('adds up to the line exactly, however it is cut', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 9_999_999 }),
        fc.integer({ min: 0, max: 999_999 }),
        fc.array(fc.integer({ min: 1, max: 50_000 }), { minLength: 1, maxLength: 12 }),
        (netMinor, taxMinor, parts) => {
          let l = { ...line, netMinor, taxMinor, qtyMilli: parts.reduce((a, b) => a + b, 0) };
          for (const qty of parts) {
            const back = creditOf(l, qty)!;
            expect(back.netMinor).toBeGreaterThanOrEqual(0);
            expect(back.taxMinor).toBeGreaterThanOrEqual(0);
            l = {
              ...l,
              creditedQtyMilli: l.creditedQtyMilli + qty,
              creditedNetMinor: l.creditedNetMinor + back.netMinor,
              creditedTaxMinor: l.creditedTaxMinor + back.taxMinor,
            };
          }
          expect([l.creditedNetMinor, l.creditedTaxMinor]).toEqual([netMinor, taxMinor]);
        },
      ),
    );
  });
});

describe('the part of a bill on an account', () => {
  const bill = [
    { ratePpm: TAX, netMinor: 2_000, taxMinor: 178 },
    { ratePpm: 0, netMinor: 500, taxMinor: 0 },
  ];
  it('is the whole bill when all of it is', () => {
    expect(partOnAccount(bill, 2_678)).toEqual({ netMinor: 2_500, taxMinor: 178, taxes: bill });
  });
  it('is shared to the cent when some was paid', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2_678 }), (amount) => {
        const p = partOnAccount(bill, amount);
        expect(p.netMinor + p.taxMinor).toBe(amount);
        expect(p.taxes.reduce((n, t) => n + t.netMinor + t.taxMinor, 0)).toBe(amount);
      }),
    );
  });
});

describe('which payments paid an invoice', () => {
  const bills = [
    { orderId: 'a', chargedMinor: 1_000, refundedMinor: 0 },
    { orderId: 'b', chargedMinor: 2_000, refundedMinor: 500 },
    { orderId: 'c', chargedMinor: 700, refundedMinor: 0 },
  ];
  const pay = (amountMinor: number, n = 1) => ({ amountMinor, n });
  const parts = (id: string, payments: { amountMinor: number; n: number }[]) =>
    paymentsOn(bills, payments, id).map((p) => [p.n, p.amountMinor]);

  it('follows them from the oldest due on', () => {
    const payments = [pay(1_200, 1), pay(1_500, 2)];
    expect(parts('a', payments)).toEqual([[1, 1_000]]);
    expect(parts('b', payments)).toEqual([
      [1, 200],
      [2, 1_300],
    ]);
    expect(parts('c', payments)).toEqual([[2, 200]]);
  });
  it('takes back the latest when money was paid back', () => {
    expect(parts('c', [pay(1_200, 1), pay(1_500, 2), pay(-200, 3)])).toEqual([]);
  });
  it('knows no other bill', () => {
    expect(parts('x', [pay(9_000)])).toEqual([]);
  });
});

describe('how an invoice stands', () => {
  const i = {
    kind: 'sale' as const,
    status: 'issued' as const,
    dueOn: '2027-01-02',
    totalMinor: 100,
    creditedMinor: 0,
    leftMinor: 100,
  };
  it('goes by what is owed and the day', () => {
    expect(invoiceState(i, '2027-01-02')).toBe('to_pay');
    expect(invoiceState(i, '2027-01-03')).toBe('late');
    expect(invoiceState({ ...i, leftMinor: 0 }, '2027-01-03')).toBe('paid');
    expect(invoiceState({ ...i, creditedMinor: 100, leftMinor: 0 }, '2027-01-03')).toBe('credited');
    expect(invoiceState({ ...i, kind: 'bills' }, '2027-01-03')).toBe('document');
    expect(invoiceState({ ...i, status: 'draft' }, '2027-01-03')).toBe('draft');
  });
  it('is in the filters a person expects', () => {
    expect(inInvoiceFilter('late', 'to_pay')).toBe(true);
    expect(inInvoiceFilter('to_pay', 'late')).toBe(false);
    expect(inInvoiceFilter('credited', 'paid')).toBe(true);
    expect(inInvoiceFilter('document', 'to_pay')).toBe(false);
    expect(inInvoiceFilter('withdrawn', 'all')).toBe(true);
  });
});

describe('the form', () => {
  const base = { id: newId(), customerId: newId(), locationId: newId() };
  const line = {
    description: 'Lunch box',
    accountId: newId(),
    qtyMilli: 1_000,
    unitPriceMinor: 100,
    taxCategoryId: null,
  };
  it('takes lines or bills, not nothing and not both discounts', () => {
    const ok = (v: object) => newInvoiceSchema.safeParse({ ...base, ...v }).success;
    const bill = newId();
    expect(ok({ kind: 'sale', lines: [line] })).toBe(true);
    expect(ok({ kind: 'sale', lines: [] })).toBe(false);
    expect(ok({ kind: 'sale', lines: [{ ...line, discountPpm: 1, discountMinor: 1 }] })).toBe(
      false,
    );
    expect(ok({ kind: 'bills', orderIds: [bill] })).toBe(true);
    expect(ok({ kind: 'bills', orderIds: [bill, bill] })).toBe(false);
  });
});
