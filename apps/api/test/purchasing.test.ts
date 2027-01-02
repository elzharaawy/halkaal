import { schema } from '@tably/db/pg';
import { newId } from '@tably/domain';
import * as fc from 'fast-check';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, withTenant, type Db } from '../src/db';
import { reconcileStock } from '../src/stock/levels';
import { reconcileEveryBusiness, recordReconciliation } from '../src/stock/reconcile-job';
import {
  bearer,
  createTestApp,
  expectPgError,
  loginAs,
  ORG_A,
  ORG_B,
  resetDatabase,
} from './helpers';

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let db: Db;
let owned: ReturnType<typeof createDb>;
let closeDb: () => Promise<void>;
beforeAll(async () => {
  ctx = await createTestApp();
  const c = createDb(process.env.DATABASE_URL!);
  db = c.db;
  owned = createDb(process.env.DATABASE_OWNER_URL!);
  closeDb = async () => {
    await c.pool.end();
    await owned.pool.end();
  };
});
afterAll(async () => {
  await ctx.app.close();
  await closeDb();
});
beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
});

const api = (
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  token: string,
  payload?: unknown,
) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: bearer(token),
    payload: payload as never,
  });
const biz = ORG_A.ids.business;
const loc = ORG_A.ids.location;

async function ok(res: Awaited<ReturnType<typeof api>>, status = 200) {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
}

interface Item {
  id: string;
  units: { id: string; name: string }[];
}
async function makeItem(name: string, category: string, baseUnit: string, factorMilli: number) {
  return (await ok(
    await api('POST', `/businesses/${biz}/stock-items`, owner, {
      name,
      category,
      baseUnit,
      units: [{ name: `Pack of ${name}`, factorMilli, isDefault: true }],
    }),
    201,
  )) as Item;
}
const makeSupplier = async (name: string, extra: object = {}) =>
  (await ok(
    await api('POST', `/businesses/${biz}/suppliers`, owner, {
      name,
      paymentTermsDays: 14,
      ...extra,
    }),
    201,
  )) as { id: string };

async function balances(): Promise<Record<string, number>> {
  const rows = await withTenant(db, ORG_A.ids.org, (tx) =>
    tx.execute<{ code: string; balance: string }>(sql`
      select a.code, sum(jl.debit_minor - jl.credit_minor) as balance
      from journal_lines jl join accounts a on a.id = jl.account_id
      where a.business_id = ${biz} group by a.code`),
  );
  return Object.fromEntries(rows.rows.map((r) => [r.code, Number(r.balance)]));
}
const reconcile = () => withTenant(db, ORG_A.ids.org, (tx) => reconcileStock(tx, biz));

const draft = async (supplierId: string, lines: object[], extra: object = {}) =>
  ok(
    await api('POST', `/locations/${loc}/purchase-orders`, owner, { supplierId, lines, ...extra }),
    201,
  );
const sendIt = (id: string) => api('POST', `/purchase-orders/${id}/send`, owner);

describe('purchase orders', () => {
  it('drafts, edits, sends and numbers orders per location', async () => {
    const flour = await makeItem('Flour', 'food', 'g', 25_000_000);
    const s = await makeSupplier('Molino');
    const a = await draft(s.id, [
      {
        stockItemId: flour.id,
        unitId: flour.units[0]!.id,
        orderedMilli: 4_000,
        unitPriceMinor: 2_150,
      },
    ]);
    expect(a).toMatchObject({ number: 1, status: 'draft', goodsMinor: 8_600, totalMinor: 8_600 });
    const b = await draft(s.id, [
      {
        stockItemId: flour.id,
        unitId: flour.units[0]!.id,
        orderedMilli: 1_500,
        unitPriceMinor: 2_150,
      },
    ]);
    expect(b.number).toBe(2);
    expect(b.goodsMinor).toBe(3_225); // 1.5 × 21.50

    const changed = await ok(
      await api('PUT', `/purchase-orders/${a.id}`, owner, {
        supplierId: s.id,
        expectedDate: '2026-12-23',
        notes: 'Rear door',
        extraMinor: 300,
        lines: [
          {
            stockItemId: flour.id,
            unitId: flour.units[0]!.id,
            orderedMilli: 2_000,
            unitPriceMinor: 2_200,
          },
        ],
      }),
    );
    expect(changed).toMatchObject({
      expectedDate: '2026-12-23',
      notes: 'Rear door',
      totalMinor: 4_700,
    });

    const sent = await ok(await sendIt(a.id));
    expect(sent.status).toBe('sent');
    expect(sent.sentAt).toBeTruthy();
    // a sent order is what was ordered
    const edit = await api('PUT', `/purchase-orders/${a.id}`, owner, {
      supplierId: s.id,
      lines: [
        {
          stockItemId: flour.id,
          unitId: flour.units[0]!.id,
          orderedMilli: 1_000,
          unitPriceMinor: 1,
        },
      ],
    });
    expect(edit.statusCode).toBe(409);
    expect(edit.json().error.code).toBe('NOT_A_DRAFT');

    const cancelled = await ok(await api('POST', `/purchase-orders/${b.id}/cancel`, owner));
    expect(cancelled.status).toBe('cancelled');
    const list = await ok(await api('GET', `/locations/${loc}/purchase-orders`, owner));
    expect(list.orders.map((o: { number: number }) => o.number)).toEqual([2, 1]);
  });

  it('takes the supplier price when none is given, and refuses nonsense', async () => {
    const flour = await makeItem('Flour', 'food', 'g', 25_000_000);
    const s = await makeSupplier('Molino');
    const line = { stockItemId: flour.id, unitId: flour.units[0]!.id, orderedMilli: 1_000 };
    const noPrice = await api('POST', `/locations/${loc}/purchase-orders`, owner, {
      supplierId: s.id,
      lines: [line],
    });
    expect(noPrice.statusCode).toBe(400);
    expect(noPrice.json().error.code).toBe('MISSING_PRICE');

    const cleaner = await makeSupplier('CleanCo', { expenseOnly: true });
    const expenseOnly = await api('POST', `/locations/${loc}/purchase-orders`, owner, {
      supplierId: cleaner.id,
      lines: [{ ...line, unitPriceMinor: 100 }],
    });
    expect(expenseOnly.statusCode).toBe(409);
    expect(expenseOnly.json().error.code).toBe('EXPENSE_ONLY');

    const noLines = await api('POST', `/locations/${loc}/purchase-orders`, owner, {
      supplierId: s.id,
      lines: [],
    });
    expect(noLines.statusCode).toBe(400);
    // a unit that belongs to another item
    const oil = await makeItem('Oil', 'food', 'ml', 5_000_000);
    const wrong = await api('POST', `/locations/${loc}/purchase-orders`, owner, {
      supplierId: s.id,
      lines: [
        { stockItemId: flour.id, unitId: oil.units[0]!.id, orderedMilli: 1_000, unitPriceMinor: 1 },
      ],
    });
    expect(wrong.statusCode).toBe(400);
  });
});

describe('receiving goods', () => {
  it('stocks the goods at their cost including tax, posts inventory against payable, and makes a bill', async () => {
    const mozz = await makeItem('Mozzarella', 'food', 'g', 1_000_000);
    const water = await makeItem('Sparkling water', 'beverage', 'ml', 9_000_000);
    const s = await makeSupplier('Greco Foods');
    const order = await draft(s.id, [
      {
        stockItemId: mozz.id,
        unitId: mozz.units[0]!.id,
        orderedMilli: 20_000,
        unitPriceMinor: 980,
      },
      {
        stockItemId: water.id,
        unitId: water.units[0]!.id,
        orderedMilli: 2_000,
        unitPriceMinor: 1_740,
      },
    ]);
    // cannot receive a draft
    const early = await api('POST', `/purchase-orders/${order.id}/receive`, owner, {
      lines: [{ poLineId: order.lines[0].id, receivedMilli: 1_000, unitPriceMinor: 980 }],
    });
    expect(early.statusCode).toBe(409);
    expect(early.json().error.code).toBe('NOT_RECEIVABLE');
    await ok(await sendIt(order.id));

    const res = await ok(
      await api('POST', `/purchase-orders/${order.id}/receive`, owner, {
        lines: [
          { poLineId: order.lines[0].id, receivedMilli: 20_000, unitPriceMinor: 980 },
          { poLineId: order.lines[1].id, receivedMilli: 2_000, unitPriceMinor: 1_740 },
        ],
        extraMinor: 1_420,
        invoiceNumber: 'INV-77',
      }),
      201,
    );
    // goods 19 600 + 3 480 = 23 080, plus 1 420 tax and delivery
    expect(res.receipt).toMatchObject({
      goodsMinor: 23_080,
      extraMinor: 1_420,
      totalMinor: 24_500,
    });
    expect(res.order.status).toBe('received');
    expect(res.short).toEqual([]);
    expect(res.priceJumps).toEqual([]);

    const bal = await balances();
    // food gets its share of the tax: 19 600 + round(1 420 × 19 600 / 23 080) = 19 600 + 1 206
    expect(bal['1200']! + bal['1210']!).toBe(24_500);
    expect(bal['1210']).toBe(3_480 + 214);
    expect(bal['2300']).toBe(-24_500);
    expect(await reconcile()).toEqual([]);

    const levels = await ok(await api('GET', `/locations/${loc}/stock-levels`, owner));
    const mozzLevel = levels.levels.find((l: { stockItemId: string }) => l.stockItemId === mozz.id);
    expect(mozzLevel).toMatchObject({ qtyMilli: 20_000_000, valueMinor: 20_806 });

    const bills = await ok(await api('GET', `/locations/${loc}/supplier-bills`, owner));
    expect(bills.bills).toHaveLength(1);
    expect(bills.bills[0]).toMatchObject({
      kind: 'goods',
      totalMinor: 24_500,
      balanceMinor: 24_500,
      status: 'open',
      invoiceNumber: 'INV-77',
      purchaseOrderNumber: 1,
    });

    // the supplier's price is remembered
    const sup = await ok(await api('GET', `/businesses/${biz}/suppliers`, owner));
    expect(JSON.stringify(sup)).toContain('980');
  });

  it('handles part deliveries, shortages, over-delivery and price jumps', async () => {
    const oil = await makeItem('Olive oil', 'food', 'ml', 5_000_000);
    const s = await makeSupplier('Greco Foods');
    const order = await draft(s.id, [
      { stockItemId: oil.id, unitId: oil.units[0]!.id, orderedMilli: 2_000, unitPriceMinor: 5_900 },
    ]);
    await ok(await sendIt(order.id));
    const lineId = order.lines[0].id;

    const first = await ok(
      await api('POST', `/purchase-orders/${order.id}/receive`, owner, {
        lines: [{ poLineId: lineId, receivedMilli: 1_000, unitPriceMinor: 6_500 }],
      }),
      201,
    );
    expect(first.order.status).toBe('part_received');
    expect(first.short).toEqual([expect.objectContaining({ shortMilli: 1_000 })]);
    // 59.00 -> 65.00 is +10.2%
    expect(first.priceJumps).toEqual([
      expect.objectContaining({ previousMinor: 5_900, priceMinor: 6_500, changePpm: 101_695 }),
    ]);
    expect(first.order.lines[0].receivedMilli).toBe(1_000);

    // nothing arrived is not a receipt
    const none = await api('POST', `/purchase-orders/${order.id}/receive`, owner, {
      lines: [{ poLineId: lineId, receivedMilli: 0, unitPriceMinor: 6_500 }],
    });
    expect(none.json().error.code).toBe('NOTHING_RECEIVED');

    // one more than the rest of the order arrives: allowed, the order is complete
    const second = await ok(
      await api('POST', `/purchase-orders/${order.id}/receive`, owner, {
        lines: [{ poLineId: lineId, receivedMilli: 2_000, unitPriceMinor: 6_500 }],
      }),
      201,
    );
    expect(second.order.status).toBe('received');
    expect(second.order.lines[0].receivedMilli).toBe(3_000);
    expect(second.priceJumps).toEqual([]); // 65.00 is now the last price
    expect(second.order.receipts).toHaveLength(2);
    expect((await balances())['1200']).toBe(6_500 + 13_000);
    expect(await reconcile()).toEqual([]);

    // a received order takes no more goods
    const late = await api('POST', `/purchase-orders/${order.id}/receive`, owner, {
      lines: [{ poLineId: lineId, receivedMilli: 1_000, unitPriceMinor: 6_500 }],
    });
    expect(late.statusCode).toBe(409);
  });

  it('can close an order that arrived short', async () => {
    const oil = await makeItem('Olive oil', 'food', 'ml', 5_000_000);
    const s = await makeSupplier('Greco Foods');
    const order = await draft(s.id, [
      { stockItemId: oil.id, unitId: oil.units[0]!.id, orderedMilli: 4_000, unitPriceMinor: 5_900 },
    ]);
    await ok(await sendIt(order.id));
    const res = await ok(
      await api('POST', `/purchase-orders/${order.id}/receive`, owner, {
        lines: [{ poLineId: order.lines[0].id, receivedMilli: 3_000, unitPriceMinor: 5_900 }],
        complete: true,
      }),
      201,
    );
    expect(res.order.status).toBe('received');
    expect(res.short).toEqual([expect.objectContaining({ shortMilli: 1_000 })]);

    // part received then closed by hand
    const o2 = await draft(s.id, [
      { stockItemId: oil.id, unitId: oil.units[0]!.id, orderedMilli: 4_000, unitPriceMinor: 5_900 },
    ]);
    await ok(await sendIt(o2.id));
    await ok(
      await api('POST', `/purchase-orders/${o2.id}/receive`, owner, {
        lines: [{ poLineId: o2.lines[0].id, receivedMilli: 1_000, unitPriceMinor: 5_900 }],
      }),
      201,
    );
    const closed = await ok(await api('POST', `/purchase-orders/${o2.id}/close`, owner));
    expect(closed.status).toBe('received');
  });
});

describe('bills and payments', () => {
  async function receivedBill(total = 10_000) {
    const flour = await makeItem('Flour', 'food', 'g', 25_000_000);
    const s = await makeSupplier('Molino');
    const order = await draft(s.id, [
      {
        stockItemId: flour.id,
        unitId: flour.units[0]!.id,
        orderedMilli: 1_000,
        unitPriceMinor: total,
      },
    ]);
    await ok(await sendIt(order.id));
    const res = await ok(
      await api('POST', `/purchase-orders/${order.id}/receive`, owner, {
        lines: [{ poLineId: order.lines[0].id, receivedMilli: 1_000, unitPriceMinor: total }],
      }),
      201,
    );
    return { billId: res.receipt.billId as string, supplierId: s.id };
  }

  it('pays from the bank in parts and refuses to overpay', async () => {
    const { billId, supplierId } = await receivedBill(10_000);
    const part = await ok(
      await api('POST', `/supplier-bills/${billId}/payments`, owner, {
        method: 'bank',
        amountMinor: 4_000,
        reference: 'TRF-1',
      }),
      201,
    );
    expect(part).toMatchObject({ paidMinor: 4_000, balanceMinor: 6_000, status: 'open' });
    const bal = await ok(await api('GET', `/businesses/${biz}/supplier-balances`, owner));
    expect(bal.balances).toEqual([{ supplierId, owedMinor: 6_000, openBills: 1, overdueBills: 0 }]);

    const over = await api('POST', `/supplier-bills/${billId}/payments`, owner, {
      method: 'bank',
      amountMinor: 6_001,
    });
    expect(over.statusCode).toBe(409);
    expect(over.json().error.code).toBe('OVERPAYMENT');

    const rest = await ok(
      await api('POST', `/supplier-bills/${billId}/payments`, owner, {
        method: 'bank',
        amountMinor: 6_000,
      }),
      201,
    );
    expect(rest).toMatchObject({ balanceMinor: 0, status: 'paid' });
    const again = await api('POST', `/supplier-bills/${billId}/payments`, owner, {
      method: 'bank',
      amountMinor: 1,
    });
    expect(again.json().error.code).toBe('ALREADY_PAID');
    const b = await balances();
    expect(b['2300']).toBe(0);
    expect(b['1100']).toBe(-10_000);
    expect(await reconcile()).toEqual([]);
  });

  it('pays from the drawer as a paid-out, and only with cash in it', async () => {
    const { billId } = await receivedBill(20_000);
    const noShift = await api('POST', `/supplier-bills/${billId}/payments`, owner, {
      method: 'cash',
      amountMinor: 2_500,
    });
    expect(noShift.statusCode).toBe(409);
    expect(noShift.json().error.code).toBe('NO_OPEN_SHIFT');

    await ok(
      await api('POST', `/locations/${loc}/shifts`, owner, { openingFloatMinor: 10_000 }),
      201,
    );
    const tooMuch = await api('POST', `/supplier-bills/${billId}/payments`, owner, {
      method: 'cash',
      amountMinor: 10_001,
    });
    expect(tooMuch.json().error.code).toBe('NOT_ENOUGH_CASH');

    const paid = await ok(
      await api('POST', `/supplier-bills/${billId}/payments`, owner, {
        method: 'cash',
        amountMinor: 2_500,
      }),
      201,
    );
    expect(paid.balanceMinor).toBe(17_500);
    const moves = await owned.db.select().from(schema.cashMovements);
    expect(moves).toHaveLength(1);
    expect(moves[0]).toMatchObject({ kind: 'out', amountMinor: 2_500 });
    const b = await balances();
    expect(b['1000']).toBe(-2_500);
    expect(b['6200']).toBeUndefined(); // not a paid-out expense: it settles a debt
    expect(b['2300']).toBe(-17_500);
  });

  it('books a bill for something that is not stock as an expense', async () => {
    const cleaner = await makeSupplier('CleanCo', { expenseOnly: true });
    const bill = await ok(
      await api('POST', `/locations/${loc}/supplier-bills`, owner, {
        supplierId: cleaner.id,
        description: 'Sanitiser and cloths',
        amountMinor: 4_500,
        invoiceNumber: 'C-9',
      }),
      201,
    );
    expect(bill).toMatchObject({ kind: 'expense', totalMinor: 4_500, status: 'open' });
    let b = await balances();
    expect(b['6300']).toBe(4_500);
    expect(b['2300']).toBe(-4_500);
    const notExpense = await api('POST', `/locations/${loc}/supplier-bills`, owner, {
      supplierId: cleaner.id,
      description: 'x',
      amountMinor: 100,
      accountCode: '1000',
    });
    expect(notExpense.json().error.code).toBe('NOT_AN_EXPENSE_ACCOUNT');
    await ok(
      await api('POST', `/supplier-bills/${bill.id}/payments`, owner, {
        method: 'bank',
        amountMinor: 4_500,
      }),
      201,
    );
    b = await balances();
    expect(b['2300']).toBe(0);
    expect(await reconcile()).toEqual([]);
  });
});

describe('supplier credit notes (phase 4 slice 7)', () => {
  it('lowers what a goods bill owes and takes the value off the stock, the rest to cost of sales', async () => {
    // 25 kg of flour for $100.00
    const flour = await makeItem('Flour', 'food', 'g', 25_000_000);
    const other = await makeItem('Sugar', 'food', 'g', 1_000_000);
    const s = await makeSupplier('Molino');
    const order = await draft(s.id, [
      {
        stockItemId: flour.id,
        unitId: flour.units[0]!.id,
        orderedMilli: 1_000,
        unitPriceMinor: 10_000,
      },
    ]);
    await ok(await sendIt(order.id));
    const res = await ok(
      await api('POST', `/purchase-orders/${order.id}/receive`, owner, {
        lines: [{ poLineId: order.lines[0].id, receivedMilli: 1_000, unitPriceMinor: 10_000 }],
      }),
      201,
    );
    const billId = res.receipt.billId as string;
    const credit = (body: object) => api('POST', `/supplier-bills/${billId}/credits`, owner, body);
    const level = async () =>
      (await ok(await api('GET', `/locations/${loc}/stock-levels`, owner))).levels.find(
        (l: { stockItemId: string }) => l.stockItemId === flour.id,
      );

    // a price allowance on what is still on hand lowers its value
    const allowed = await ok(
      await credit({ amountMinor: 1_500, reason: 'Price agreed lower', stockItemId: flour.id }),
      201,
    );
    expect(allowed).toMatchObject({ creditedMinor: 1_500, balanceMinor: 8_500, status: 'open' });
    expect(allowed.credits[0]).toMatchObject({ amountMinor: 1_500, qtyMilli: 0 });
    expect(await level()).toMatchObject({ qtyMilli: 25_000_000, valueMinor: 8_500 });

    // 5 kg sent back for $20.00: they were worth $17.00 on the books, so $3.00 is a saving on cost of sales
    const back = await ok(
      await credit({
        amountMinor: 2_000,
        reason: 'Damaged bags',
        creditNumber: 'CN-12',
        stockItemId: flour.id,
        qtyMilli: 5_000_000,
      }),
      201,
    );
    expect(back.balanceMinor).toBe(6_500);
    expect(await level()).toMatchObject({ qtyMilli: 20_000_000, valueMinor: 6_800 });
    const b = await balances();
    expect(b['1200']).toBe(6_800);
    expect(b['2300']).toBe(-6_500);
    expect(b['5000']).toBe(-300);

    const refuse = async (body: object, code: string) =>
      expect((await credit(body)).json().error.code).toBe(code);
    await refuse({ amountMinor: 6_501, reason: 'x', stockItemId: flour.id }, 'MORE_THAN_OWED');
    await refuse({ amountMinor: 100, reason: 'x' }, 'ITEM_REQUIRED');
    await refuse({ amountMinor: 100, reason: 'x', stockItemId: other.id }, 'NOT_ON_BILL');
    await refuse(
      { amountMinor: 100, reason: 'x', stockItemId: flour.id, qtyMilli: 20_000_001 },
      'NOT_ENOUGH_STOCK',
    );
    // the payment sees the credits
    expect(
      (
        await api('POST', `/supplier-bills/${billId}/payments`, owner, {
          method: 'bank',
          amountMinor: 6_501,
        })
      ).json().error.code,
    ).toBe('OVERPAYMENT');
    const paid = await ok(
      await api('POST', `/supplier-bills/${billId}/payments`, owner, {
        method: 'bank',
        amountMinor: 6_500,
      }),
      201,
    );
    expect(paid).toMatchObject({ balanceMinor: 0, status: 'paid' });
    expect((await balances())['2300']).toBe(0);
    expect(await reconcile()).toEqual([]);
  });

  it('credits an expense bill against its expense account', async () => {
    const cleaner = await makeSupplier('CleanCo', { expenseOnly: true });
    const bill = await ok(
      await api('POST', `/locations/${loc}/supplier-bills`, owner, {
        supplierId: cleaner.id,
        description: 'Sanitiser',
        amountMinor: 4_500,
      }),
      201,
    );
    const out = await ok(
      await api('POST', `/supplier-bills/${bill.id}/credits`, owner, {
        amountMinor: 500,
        reason: 'One box missing',
      }),
      201,
    );
    expect(out).toMatchObject({ balanceMinor: 4_000, creditedMinor: 500 });
    const b = await balances();
    expect(b['6300']).toBe(4_000);
    expect(b['2300']).toBe(-4_000);
    const bal = await ok(await api('GET', `/businesses/${biz}/supplier-balances`, owner));
    expect(bal.balances[0].owedMinor).toBe(4_000);
  });
});

describe('sent twice, booked once (phase 8 slice 1)', () => {
  /** A bill typed by hand for $100.00, so a doubled payment would still fit under what is owed. */
  async function typedBill(supplier = 'CleanCo') {
    const s = await makeSupplier(supplier, { expenseOnly: true });
    const bill = await ok(
      await api('POST', `/locations/${loc}/supplier-bills`, owner, {
        supplierId: s.id,
        description: 'Sanitiser',
        amountMinor: 10_000,
      }),
      201,
    );
    return { billId: bill.id as string, supplierId: s.id };
  }
  const code = (res: Awaited<ReturnType<typeof api>>) => [res.statusCode, res.json().error?.code];
  const statuses = (all: Awaited<ReturnType<typeof api>>[]) => all.map((r) => r.statusCode).sort();

  it('takes a bank payment once when the same form arrives again', async () => {
    const { billId } = await typedBill();
    const url = `/supplier-bills/${billId}/payments`;
    const form = { id: newId(), method: 'bank', amountMinor: 4_000, reference: 'TRF-1' };
    const first = await ok(await api('POST', url, owner, form), 201);
    expect(first.payments.map((p: { id: string }) => p.id)).toEqual([form.id]);
    const again = await ok(await api('POST', url, owner, form));
    expect(again).toMatchObject({ paidMinor: 4_000, balanceMinor: 6_000 });
    expect(await balances()).toMatchObject({ '1100': -4_000, '2300': -6_000 });

    // the same form with anything else in it is refused, whatever the difference
    for (const other of [{ amountMinor: 3_000 }, { reference: 'TRF-2' }, { method: 'cash' }])
      expect(code(await api('POST', url, owner, { ...form, ...other }))).toEqual([
        409,
        'PAYMENT_EXISTS',
      ]);
    const elsewhere = await typedBill('FixIt');
    expect(
      code(await api('POST', `/supplier-bills/${elsewhere.billId}/payments`, owner, form)),
    ).toEqual([409, 'PAYMENT_EXISTS']);

    // a second payment of the same amount is its own form, and counts
    await ok(await api('POST', url, owner, { ...form, id: newId() }), 201);
    expect((await balances())['2300']).toBe(-2_000 - 10_000);
  });

  it('answers a payment sent again after it settled the bill', async () => {
    const { billId } = await typedBill();
    const url = `/supplier-bills/${billId}/payments`;
    const form = { id: newId(), method: 'bank', amountMinor: 10_000 };
    await ok(await api('POST', url, owner, form), 201);
    expect(await ok(await api('POST', url, owner, form))).toMatchObject({ status: 'paid' });
  });

  it('takes one payment from five that arrive at the same moment, and the cash once', async () => {
    const { billId } = await typedBill();
    await ok(
      await api('POST', `/locations/${loc}/shifts`, owner, { openingFloatMinor: 50_000 }),
      201,
    );
    const url = `/supplier-bills/${billId}/payments`;
    for (const method of ['bank', 'cash']) {
      const form = { id: newId(), method, amountMinor: 1_500 };
      const all = await Promise.all(Array.from({ length: 5 }, () => api('POST', url, owner, form)));
      expect(statuses(all)).toEqual([200, 200, 200, 200, 201]);
    }
    expect(await owned.db.select().from(schema.supplierPayments)).toHaveLength(2);
    expect(await owned.db.select().from(schema.cashMovements)).toHaveLength(1);
    expect(await balances()).toMatchObject({ '1000': -1_500, '1100': -1_500, '2300': -7_000 });
  });

  it('enters a bill once, also when it arrives five times at once', async () => {
    const s = await makeSupplier('CleanCo', { expenseOnly: true });
    const other = await makeSupplier('FixIt', { expenseOnly: true });
    const url = `/locations/${loc}/supplier-bills`;
    const form = {
      id: newId(),
      supplierId: s.id,
      description: 'Cloths',
      amountMinor: 4_500,
      invoiceNumber: 'C-9',
    };
    const all = await Promise.all(Array.from({ length: 5 }, () => api('POST', url, owner, form)));
    expect(statuses(all)).toEqual([200, 200, 200, 200, 201]);
    expect(new Set(all.map((r) => r.json().id))).toEqual(new Set([form.id]));
    expect(await balances()).toMatchObject({ '6300': 4_500, '2300': -4_500 });
    for (const change of [
      { supplierId: other.id },
      { description: 'Mops' },
      { amountMinor: 4_501 },
      { invoiceNumber: null },
      { billDate: '2026-01-02' },
      { accountCode: '6520' },
    ])
      expect(code(await api('POST', url, owner, { ...form, ...change }))).toEqual([
        409,
        'BILL_EXISTS',
      ]);
    expect(await balances()).toMatchObject({ '6300': 4_500, '2300': -4_500 });
  });

  it('takes a credit note once, with its stock', async () => {
    const flour = await makeItem('Flour', 'food', 'g', 25_000_000);
    const s = await makeSupplier('Molino');
    const order = await draft(s.id, [
      {
        stockItemId: flour.id,
        unitId: flour.units[0]!.id,
        orderedMilli: 1_000,
        unitPriceMinor: 10_000,
      },
    ]);
    await ok(await sendIt(order.id));
    const res = await ok(
      await api('POST', `/purchase-orders/${order.id}/receive`, owner, {
        lines: [{ poLineId: order.lines[0].id, receivedMilli: 1_000, unitPriceMinor: 10_000 }],
      }),
      201,
    );
    const url = `/supplier-bills/${res.receipt.billId}/credits`;
    const form = {
      id: newId(),
      amountMinor: 2_000,
      reason: 'Damaged',
      stockItemId: flour.id,
      qtyMilli: 5_000_000,
    };
    const all = await Promise.all(Array.from({ length: 5 }, () => api('POST', url, owner, form)));
    expect(statuses(all)).toEqual([200, 200, 200, 200, 201]);
    expect(await balances()).toMatchObject({ '1200': 8_000, '2300': -8_000 });
    for (const change of [
      { amountMinor: 1_999 },
      { reason: 'Late' },
      { creditNumber: 'CN-1' },
      { qtyMilli: 0 },
    ])
      expect(code(await api('POST', url, owner, { ...form, ...change }))).toEqual([
        409,
        'CREDIT_EXISTS',
      ]);
    expect(await reconcile()).toEqual([]);
  });
});

describe('a delivery sent twice (phase 8 slice 1)', () => {
  /** 10 bags of flour at $20.00 and 10 tins at $5.00 ordered. */
  async function sentOrder() {
    const flour = await makeItem('Flour', 'food', 'g', 25_000_000);
    const tins = await makeItem('Tomatoes', 'food', 'g', 2_500_000);
    const s = await makeSupplier('Molino');
    const order = await draft(
      s.id,
      [flour, tins].map((i, n) => ({
        stockItemId: i.id,
        unitId: i.units[0]!.id,
        orderedMilli: 10_000,
        unitPriceMinor: n === 0 ? 2_000 : 500,
      })),
    );
    await ok(await sendIt(order.id));
    const [a, b] = order.lines as { id: string }[];
    return { orderId: order.id as string, flour, a: a!.id, b: b!.id, supplierId: s.id };
  }
  const receiveUrl = (orderId: string) => `/purchase-orders/${orderId}/receive`;
  /** 4 bags, no tins, $1.00 of delivery: $81.00. */
  const part = (o: { a: string; b: string }, extra: object = {}) => ({
    id: newId(),
    lines: [
      { poLineId: o.a, receivedMilli: 4_000, unitPriceMinor: 2_000 },
      { poLineId: o.b, receivedMilli: 0, unitPriceMinor: 500 },
    ],
    extraMinor: 100,
    invoiceNumber: 'DN-1',
    ...extra,
  });
  const counts = async () => ({
    receipts: (await owned.db.select().from(schema.goodsReceipts)).length,
    movements: (await owned.db.select().from(schema.stockMovements)).length,
    bills: (await owned.db.select().from(schema.supplierBills)).length,
  });
  const onHand = async (itemId: string) =>
    (await ok(await api('GET', `/locations/${loc}/stock-levels`, owner))).levels.find(
      (l: { stockItemId: string }) => l.stockItemId === itemId,
    );

  it('adds the stock and the bill of a part delivery once', async () => {
    const o = await sentOrder();
    const form = part(o);
    const first = await ok(await api('POST', receiveUrl(o.orderId), owner, form), 201);
    const again = await ok(await api('POST', receiveUrl(o.orderId), owner, form));
    expect(again.receipt).toEqual(first.receipt);
    expect(again.receipt.id).toBe(form.id);
    expect(again.short).toEqual(first.short);
    expect(again.order.status).toBe('part_received');
    expect(await counts()).toEqual({ receipts: 1, movements: 1, bills: 1 });
    expect(await onHand(o.flour.id)).toMatchObject({ qtyMilli: 100_000_000, valueMinor: 8_100 });
    expect(await balances()).toMatchObject({ '1200': 8_100, '2300': -8_100 });
    expect(await reconcile()).toEqual([]);
  });

  it('adds it once from five that arrive at the same moment', async () => {
    const o = await sentOrder();
    const form = part(o);
    const all = await Promise.all(
      Array.from({ length: 5 }, () => api('POST', receiveUrl(o.orderId), owner, form)),
    );
    expect(all.map((r) => r.statusCode).sort()).toEqual([200, 200, 200, 200, 201]);
    expect(await counts()).toEqual({ receipts: 1, movements: 1, bills: 1 });
    expect(await balances()).toMatchObject({ '1200': 8_100, '2300': -8_100 });
  });

  it('counts two real part deliveries with the same quantities, both', async () => {
    const o = await sentOrder();
    await ok(await api('POST', receiveUrl(o.orderId), owner, part(o)), 201);
    await ok(await api('POST', receiveUrl(o.orderId), owner, part(o)), 201);
    // an HQ from before this change sends no id: each is a delivery of its own, as it was
    const { id: _id, ...old } = part(o);
    await ok(await api('POST', receiveUrl(o.orderId), owner, old), 201);
    expect(await counts()).toEqual({ receipts: 3, movements: 3, bills: 3 });
    expect(await onHand(o.flour.id)).toMatchObject({ qtyMilli: 300_000_000, valueMinor: 24_300 });
    expect(await balances()).toMatchObject({ '1200': 24_300, '2300': -24_300 });
    expect(await reconcile()).toEqual([]);
  });

  it('answers a repeat after the delivery closed the order', async () => {
    const o = await sentOrder();
    const form = part(o, { complete: true });
    await ok(await api('POST', receiveUrl(o.orderId), owner, form), 201);
    const again = await ok(await api('POST', receiveUrl(o.orderId), owner, form));
    expect(again.order.status).toBe('received');
    expect(await counts()).toEqual({ receipts: 1, movements: 1, bills: 1 });
  });

  it('refuses the same form with anything else in it', async () => {
    const o = await sentOrder();
    const form = part(o);
    await ok(await api('POST', receiveUrl(o.orderId), owner, form), 201);
    const line = form.lines[0]!;
    for (const change of [
      { lines: [{ ...line, receivedMilli: 3_000 }] },
      { lines: [{ ...line, unitPriceMinor: 2_001 }] },
      { lines: [line, { poLineId: o.b, receivedMilli: 1_000, unitPriceMinor: 500 }] },
      { extraMinor: 0 },
      { invoiceNumber: 'DN-2' },
      { note: 'Late' },
      { complete: true },
    ]) {
      const res = await api('POST', receiveUrl(o.orderId), owner, { ...form, ...change });
      expect([res.statusCode, res.json().error?.code], JSON.stringify(change)).toEqual([
        409,
        'DELIVERY_EXISTS',
      ]);
    }
    expect(await counts()).toEqual({ receipts: 1, movements: 1, bills: 1 });
  });
});

describe('bills in lines (phase 8 slice 1)', () => {
  const url = `/locations/${loc}/supplier-bills`;
  const code = (res: Awaited<ReturnType<typeof api>>) => [res.statusCode, res.json().error?.code];
  const ids = async (...codes: string[]) => {
    const { accounts } = await ok(await api('GET', `/locations/${loc}/bill-accounts`, owner));
    return codes.map((c) => accounts.find((a: { code: string }) => a.code === c).id as string);
  };
  /** The plan's example: gloves with a discount and tax, and a repair without either (§4.2). */
  async function example() {
    const [gloves, repair] = await ids('6300', '6520');
    const s = await makeSupplier('CleanCo', { expenseOnly: true });
    return {
      id: newId(),
      supplierId: s.id,
      invoiceNumber: 'CC-1',
      invoiceTotalMinor: 16_899,
      lines: [
        {
          description: 'Gloves',
          accountId: gloves,
          qtyMilli: 10_000,
          unitPriceMinor: 500,
          discountPpm: 100_000,
          taxRatePpm: 88_750,
        },
        {
          description: 'Dishwasher repair',
          accountId: repair,
          qtyMilli: 1_000,
          unitPriceMinor: 12_000,
          taxRatePpm: 0,
        },
      ],
    };
  }

  it('books each line to its account and owes the total on the invoice, to the cent', async () => {
    const form = await example();
    const bill = await ok(await api('POST', url, owner, form), 201);
    expect(bill).toMatchObject({
      id: form.id,
      totalMinor: 16_899,
      balanceMinor: 16_899,
      description: 'Gloves and 1 more',
      createdByName: expect.any(String),
      lines: [
        {
          lineNo: 1,
          accountCode: '6300',
          discountMinor: 500,
          taxMinor: 399,
          totalMinor: 4_899,
          creditedMinor: 0,
        },
        { lineNo: 2, accountCode: '6520', discountMinor: 0, taxMinor: 0, totalMinor: 12_000 },
      ],
    });
    expect(await balances()).toEqual({ '6300': 4_899, '6520': 12_000, '2300': -16_899 });
    // The page of the bill, with its entry for somebody who may see the books.
    const page = await ok(await api('GET', `/supplier-bills/${bill.id}`, owner));
    expect(page.bill).toEqual(bill);
    expect(page.books.entry.ref).toMatch(/^JE-\d{6}$/);
    expect(
      page.books.entry.lines.map((l: { code: string; debitMinor: number; creditMinor: number }) => [
        l.code,
        l.debitMinor,
        l.creditMinor,
      ]),
    ).toEqual([
      ['6300', 4_899, 0],
      ['6520', 12_000, 0],
      ['2300', 0, 16_899],
    ]);
    const [row] = await owned.db.select().from(schema.supplierBills);
    expect(row).toMatchObject({ lineCount: 2, createdByMembershipId: expect.any(String) });
  });

  it('takes the tax the supplier printed, and two lines of one account as one posting', async () => {
    const form = await example();
    const [gloves] = await ids('6300');
    const lines = [
      { ...form.lines[0]!, taxMinor: 401 },
      { ...form.lines[1]!, accountId: gloves, discountMinor: 1_000 },
    ];
    const bill = await ok(
      await api('POST', url, owner, { ...form, lines, invoiceTotalMinor: 15_901 }),
      201,
    );
    expect(await balances()).toEqual({ '6300': 15_901, '2300': -15_901 });
    const page = await ok(await api('GET', `/supplier-bills/${bill.id}`, owner));
    expect(page.books.entry.lines).toHaveLength(2);
    const far = [{ ...form.lines[0]!, taxMinor: 405 }];
    expect(
      (
        await api('POST', url, owner, {
          ...form,
          id: newId(),
          lines: far,
          invoiceTotalMinor: 4_905,
        })
      ).statusCode,
    ).toBe(400);
  });

  it('refuses lines that do not add up, or an account that is not for expenses', async () => {
    const form = await example();
    const post = (change: object) => api('POST', url, owner, { ...form, id: newId(), ...change });
    for (const invoiceTotalMinor of [16_898, 16_900])
      expect(code(await post({ invoiceTotalMinor }))).toEqual([400, 'TOTAL_MISMATCH']);
    expect((await post({ invoiceTotalMinor: undefined })).statusCode).toBe(400);
    expect((await post({ lines: [] })).statusCode).toBe(400);

    const all = await owned.db.select().from(schema.accounts);
    const mine = (c: string) => all.find((a) => a.businessId === biz && a.code === c)!.id;
    const foreign = all.find((a) => a.businessId !== biz && a.code === '6300')!.id;
    await owned.db
      .update(schema.accounts)
      .set({ isActive: false })
      .where(eq(schema.accounts.id, mine('6540')));
    const refused = [mine('1200'), mine('2300'), mine('1000'), mine('5000'), mine('6100')];
    for (const accountId of [...refused, mine('6540'), foreign, newId()])
      expect(code(await post({ lines: [form.lines[0], { ...form.lines[1], accountId }] }))).toEqual(
        [400, 'NOT_AN_EXPENSE_ACCOUNT'],
      );
    expect(await balances()).toEqual({});
    expect(await owned.db.select().from(schema.supplierBills)).toEqual([]);
  });

  it('enters it once from five that arrive at once, and refuses the form with other lines', async () => {
    const form = await example();
    const all = await Promise.all(Array.from({ length: 5 }, () => api('POST', url, owner, form)));
    expect(all.map((r) => r.statusCode).sort()).toEqual([200, 200, 200, 200, 201]);
    const [a, b] = form.lines;
    for (const lines of [
      [b, a],
      [{ ...a, description: 'Mops' }, b],
      [{ ...a, qtyMilli: 5_000, unitPriceMinor: 1_000 }, b],
      [{ ...a, accountId: b!.accountId }, b],
      [{ ...a, discountPpm: null, discountMinor: 500 }, b],
    ])
      expect(code(await api('POST', url, owner, { ...form, lines }))).toEqual([409, 'BILL_EXISTS']);
    expect((await balances())['2300']).toBe(-16_899);
    expect(await owned.db.select().from(schema.supplierBillLines)).toHaveLength(2);
  });

  it('takes a credit note off the account of its line, and never more than the line', async () => {
    const form = await example();
    const bill = await ok(await api('POST', url, owner, form), 201);
    const [gloves, repair] = bill.lines as { id: string }[];
    const credit = (body: object) =>
      api('POST', `/supplier-bills/${bill.id}/credits`, owner, { reason: 'Wrong price', ...body });
    expect(code(await credit({ amountMinor: 100 }))).toEqual([400, 'LINE_REQUIRED']);
    expect(code(await credit({ amountMinor: 100, billLineId: newId() }))).toEqual([
      400,
      'NOT_ON_BILL',
    ]);
    expect(code(await credit({ amountMinor: 4_900, billLineId: gloves!.id }))).toEqual([
      409,
      'MORE_THAN_LINE',
    ]);
    const one = { id: newId(), amountMinor: 2_000, billLineId: repair!.id };
    const all = await Promise.all(Array.from({ length: 5 }, () => credit(one)));
    expect(all.map((r) => r.statusCode).sort()).toEqual([200, 200, 200, 200, 201]);
    expect(code(await credit({ ...one, billLineId: gloves!.id }))).toEqual([409, 'CREDIT_EXISTS']);
    const after = await ok(await credit({ amountMinor: 4_899, billLineId: gloves!.id }), 201);
    expect(after.lines.map((l: { creditedMinor: number }) => l.creditedMinor)).toEqual([
      4_899, 2_000,
    ]);
    expect(code(await credit({ amountMinor: 1, billLineId: gloves!.id }))).toEqual([
      409,
      'MORE_THAN_LINE',
    ]);
    expect(await balances()).toEqual({ '6300': 0, '6520': 10_000, '2300': -10_000 });
    const page = await ok(await api('GET', `/supplier-bills/${bill.id}`, owner));
    expect(Object.keys(page.books.settled).sort()).toEqual(
      after.credits.map((c: { id: string }) => c.id).sort(),
    );
  });

  it('keeps out of a locked month', async () => {
    const form = await example();
    await ok(
      await api('POST', `/businesses/${biz}/period-locks`, owner, { month: '2026-01' }),
      201,
    );
    expect(code(await api('POST', url, owner, { ...form, billDate: '2026-01-20' }))).toEqual([
      409,
      'PERIOD_LOCKED',
    ]);
    expect(await owned.db.select().from(schema.supplierBillLines)).toEqual([]);
  });

  /** A bill as it was saved before there were lines: no rows of its own, only the total. */
  const makeOld = (id: string) =>
    owned.db.transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.execute(sql`update supplier_credits set bill_line_id = null where bill_id = ${id}`);
      await tx.execute(sql`delete from supplier_bill_lines where bill_id = ${id}`);
      await tx.execute(
        sql`update supplier_bills set line_count = 0, created_by_membership_id = null where id = ${id}`,
      );
    });

  it('opens an old bill as one line, with the balance it had, and it can be paid and credited', async () => {
    const s = await makeSupplier('FixIt', { expenseOnly: true });
    const form = {
      id: newId(),
      supplierId: s.id,
      description: 'Oven repair',
      amountMinor: 30_000,
      accountCode: '6520',
    };
    await ok(await api('POST', url, owner, form), 201);
    await ok(
      await api('POST', `/supplier-bills/${form.id}/payments`, owner, {
        method: 'bank',
        amountMinor: 10_000,
      }),
      201,
    );
    const credit = (body: object) =>
      api('POST', `/supplier-bills/${form.id}/credits`, owner, { reason: 'Allowance', ...body });
    const before = await ok(await credit({ amountMinor: 2_500 }), 201);
    const books = await balances();
    await makeOld(form.id);

    const { bill, books: seen } = await ok(await api('GET', `/supplier-bills/${form.id}`, owner));
    expect(bill).toMatchObject({
      balanceMinor: 17_500,
      paidMinor: 10_000,
      creditedMinor: 2_500,
      status: before.status,
      lines: [
        {
          id: null,
          description: 'Oven repair',
          accountCode: '6520',
          qtyMilli: 1_000,
          unitPriceMinor: 30_000,
          taxRatePpm: null,
          totalMinor: 30_000,
          creditedMinor: 2_500,
        },
      ],
    });
    expect(seen.entry.lines).toHaveLength(2);
    expect(await balances()).toEqual(books);
    // The same form sent again by the HQ of then is still the same bill.
    expect((await api('POST', url, owner, form)).statusCode).toBe(200);
    expect(code(await credit({ amountMinor: 1, billLineId: newId() }))).toEqual([
      400,
      'NOT_ON_BILL',
    ]);
    await ok(await credit({ amountMinor: 500 }), 201);
    const paid = await ok(
      await api('POST', `/supplier-bills/${form.id}/payments`, owner, {
        method: 'bank',
        amountMinor: 17_000,
      }),
      201,
    );
    expect(paid.status).toBe('paid');
    expect(await balances()).toMatchObject({ '2300': 0, '6520': 27_000 });
  });

  it('shows what a delivery billed, tax and delivery with it', async () => {
    const flour = await makeItem('Flour', 'food', 'g', 25_000_000);
    const boxes = await makeItem('Boxes', 'packaging', 'each', 100_000);
    const s = await makeSupplier('Molino');
    const order = await draft(
      s.id,
      [flour, boxes].map((i) => ({
        stockItemId: i.id,
        unitId: i.units[0]!.id,
        orderedMilli: 2_000,
        unitPriceMinor: 1_000,
      })),
    );
    await ok(await sendIt(order.id));
    const { receipt } = await ok(
      await api('POST', `/purchase-orders/${order.id}/receive`, owner, {
        lines: order.lines.map((l: { id: string }) => ({
          poLineId: l.id,
          receivedMilli: 2_000,
          unitPriceMinor: 1_000,
        })),
        extraMinor: 301,
      }),
      201,
    );
    const { bill, books } = await ok(await api('GET', `/supplier-bills/${receipt.billId}`, owner));
    expect(bill.lines).toMatchObject([
      { description: 'Flour', accountCode: '1200', unitName: 'Pack of Flour', qtyMilli: 2_000 },
      { description: 'Boxes', accountCode: '1220', unitPriceMinor: 1_000 },
    ]);
    const sum = (key: string) =>
      bill.lines.reduce((n: number, l: Record<string, number>) => n + l[key]!, 0);
    expect([sum('taxMinor'), sum('totalMinor'), bill.totalMinor]).toEqual([301, 4_301, 4_301]);
    expect(books.entry.lines).toHaveLength(3);
  });

  it('is watched by the database: lines that do not add up, change or cross businesses are refused', async () => {
    const form = await example();
    const bill = await ok(await api('POST', url, owner, form), 201);
    const line = (change: object) => ({
      orgId: ORG_A.ids.org,
      billId: bill.id as string,
      lineNo: 3,
      description: 'More',
      accountId: form.lines[0]!.accountId!,
      qtyMilli: 1_000,
      unitPriceMinor: 0,
      discountMinor: 0,
      taxRatePpm: 0,
      taxMinor: 0,
      totalMinor: 0,
      ...change,
    });
    const { supplierBillLines, supplierBills } = schema;
    await expectPgError(owned.db.insert(supplierBillLines).values(line({})), /3 lines, not 2/);
    const [old] = await owned.db.select().from(supplierBills);
    const fresh = { ...old!, id: newId(), entryNo: undefined };
    await expectPgError(
      owned.db.transaction(async (tx) => {
        await tx.insert(supplierBills).values({ ...fresh, lineCount: 1, totalMinor: 500 });
        await tx
          .insert(supplierBillLines)
          .values(line({ billId: fresh.id, unitPriceMinor: 499, totalMinor: 499 }));
      }),
      /add up to 499, not 500/,
    );
    await expectPgError(
      owned.db.insert(supplierBills).values({ ...fresh, lineCount: 1 }),
      /0 lines, not 1/,
    );
    for (const stmt of [
      sql`update supplier_bill_lines set total_minor = 1`,
      sql`delete from supplier_bill_lines`,
    ]) {
      await expectPgError(owned.db.execute(stmt), /cannot be changed|immutable/i);
      await expectPgError(
        withTenant(db, ORG_A.ids.org, (tx) => tx.execute(stmt)),
        /permission denied/i,
      );
    }
    expect(
      await withTenant(db, ORG_B.ids.org, (tx) => tx.select().from(supplierBillLines)),
    ).toEqual([]);
  });

  it('shows the entry to nobody without the books, and the accounts only by name', async () => {
    const bill = await ok(await api('POST', url, owner, await example()), 201);
    const login = { email: 'mgr@alpha.test', password: 'member-password-1' };
    await ok(
      await api('POST', '/staff', owner, {
        displayName: 'Manager',
        roleKey: 'manager',
        locationId: loc,
        ...login,
      }),
      201,
    );
    const manager = await loginAs(ctx.app, login.email, login.password);
    const page = await ok(await api('GET', `/supplier-bills/${bill.id}`, manager));
    expect(page.books).toBeNull();
    expect(page.bill.lines).toHaveLength(2);
    const { accounts } = await ok(await api('GET', `/locations/${loc}/bill-accounts`, manager));
    expect(accounts.length).toBeGreaterThan(3);
    for (const a of accounts) {
      expect(Object.keys(a).sort()).toEqual(
        // Expenses, and the one account for equipment (phase 9 slice 7).
        a.code === '1500' ? ['code', 'equipment', 'id', 'name'] : ['code', 'id', 'name'],
      );
      expect(a.code).toMatch(a.equipment ? /^1500$/ : /^6/);
    }
    expect(accounts.filter((a: { equipment: boolean }) => a.equipment)).toHaveLength(1);
    const other = await loginAs(ctx.app, ORG_B.ownerEmail);
    expect((await api('GET', `/supplier-bills/${bill.id}`, other)).statusCode).toBe(404);
    expect((await api('GET', `/locations/${loc}/bill-accounts`, other)).statusCode).toBe(404);
  });
});

describe('supplier balances', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("calls a bill overdue by the location's day, not the UTC day", async () => {
    await owned.db
      .update(schema.locations)
      .set({ timezone: 'America/New_York' })
      .where(eq(schema.locations.id, loc));
    // 9 in the evening of the 9th in New York is already the 10th in UTC
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-10T02:00:00Z') });
    owner = await loginAs(ctx.app, ORG_A.ownerEmail);
    const s = await makeSupplier('CleanCo', { expenseOnly: true, paymentTermsDays: 0 });
    const bill = await ok(
      await api('POST', `/locations/${loc}/supplier-bills`, owner, {
        supplierId: s.id,
        description: 'Sanitiser',
        amountMinor: 4_500,
      }),
      201,
    );
    expect(bill).toMatchObject({ dueDate: '2026-12-09', status: 'open' });
    const overdue = async () =>
      (await ok(await api('GET', `/businesses/${biz}/supplier-balances`, owner))).balances[0]
        .overdueBills;
    expect(await overdue()).toBe(0);
    vi.setSystemTime(new Date('2026-12-10T14:00:00Z')); // the morning after, there too
    owner = await loginAs(ctx.app, ORG_A.ownerEmail);
    expect(await overdue()).toBe(1);
  });
});

describe('suppliers against account 2300 (phase 8 slice 1)', () => {
  const balancesOf = async (token = owner) =>
    ok(await api('GET', `/businesses/${biz}/supplier-balances`, token));
  const check = () =>
    withTenant(db, ORG_A.ids.org, (tx) => recordReconciliation(tx, ORG_A.ids.org, biz, null));
  const manual = async (reverseOn: string | null = null) => {
    const { accounts } = await ok(await api('GET', `/businesses/${biz}/accounts`, owner));
    const id = (c: string) => accounts.find((a: { code: string }) => a.code === c).id;
    return ok(
      await api('POST', `/businesses/${biz}/manual-entries`, owner, {
        entryDate: '2026-01-10',
        description: 'Old debt to Molino',
        autoReverseOn: reverseOn,
        lines: [
          { accountId: id('3900'), debitMinor: 25_000, creditMinor: 0 },
          { accountId: id('2300'), debitMinor: 0, creditMinor: 25_000 },
        ],
        submit: true,
      }),
      201,
    );
  };

  it('shows bills, what was typed by hand and the account, and they add up', async () => {
    const s = await makeSupplier('CleanCo', { expenseOnly: true });
    const none = await balancesOf();
    expect(none.books).toEqual({ billsMinor: 0, typedMinor: 0, balanceMinor: 0, matches: true });
    const bill = await ok(
      await api('POST', `/locations/${loc}/supplier-bills`, owner, {
        supplierId: s.id,
        description: 'Sanitiser',
        amountMinor: 10_000,
      }),
      201,
    );
    await ok(
      await api('POST', `/supplier-bills/${bill.id}/payments`, owner, {
        method: 'bank',
        amountMinor: 4_000,
      }),
      201,
    );
    await ok(
      await api('POST', `/supplier-bills/${bill.id}/credits`, owner, {
        amountMinor: 500,
        reason: 'Short',
      }),
      201,
    );
    await manual();
    const books = { billsMinor: 5_500, typedMinor: 25_000, balanceMinor: 30_500, matches: true };
    expect(await balancesOf()).toMatchObject({
      account: { code: '2300', name: 'Accounts payable' },
      books,
    });
    expect((await check()).problems).toEqual([]);
    // Typed with its own reversal: nothing is left of it, and both halves count as typed.
    await manual('2026-01-11');
    expect((await balancesOf()).books).toEqual(books);
    // The business's own name for the account.
    await owned.db
      .update(schema.accounts)
      .set({ name: 'Owed to suppliers' })
      .where(and(eq(schema.accounts.code, '2300'), eq(schema.accounts.businessId, biz)));
    expect((await balancesOf()).account.name).toBe('Owed to suppliers');
  });

  it('says so when they differ, here and in the hourly check, also without any stock', async () => {
    const s = await makeSupplier('CleanCo', { expenseOnly: true });
    await ok(
      await api('POST', `/locations/${loc}/supplier-bills`, owner, {
        supplierId: s.id,
        description: 'Sanitiser',
        amountMinor: 10_000,
      }),
      201,
    );
    expect(await reconcileEveryBusiness(db)).toEqual({ checked: 1, failed: 0 });
    await owned.db.transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.execute(sql`update supplier_bills set total_minor = 9999`);
    });
    expect((await balancesOf()).books.matches).toBe(false);
    expect((await check()).problems).toEqual([
      {
        what: 'supplier_debt_vs_ledger',
        detail: 'Suppliers: $99.99 owed on bills and $0.00 typed by hand, $100.00 on account 2300',
      },
    ]);
    expect((await reconcileEveryBusiness(db)).failed).toBe(1);
  });

  it('keeps the figures of the books from people without them', async () => {
    const login = { email: 'mgr@alpha.test', password: 'member-password-1' };
    const staff = { displayName: 'Manager', roleKey: 'manager', locationId: null, ...login };
    await ok(await api('POST', '/staff', owner, staff), 201);
    const manager = await loginAs(ctx.app, login.email, login.password);
    expect(await balancesOf(manager)).toMatchObject({ books: null, account: { code: '2300' } });
  });
});

describe('history and access', () => {
  it('never lets a receipt, bill or payment change, or the lines of a sent order', async () => {
    const flour = await makeItem('Flour', 'food', 'g', 25_000_000);
    const s = await makeSupplier('Molino');
    const order = await draft(s.id, [
      {
        stockItemId: flour.id,
        unitId: flour.units[0]!.id,
        orderedMilli: 1_000,
        unitPriceMinor: 2_000,
      },
    ]);
    await ok(await sendIt(order.id));
    const res = await ok(
      await api('POST', `/purchase-orders/${order.id}/receive`, owner, {
        lines: [{ poLineId: order.lines[0].id, receivedMilli: 1_000, unitPriceMinor: 2_000 }],
      }),
      201,
    );
    await ok(
      await api('POST', `/supplier-bills/${res.receipt.billId}/payments`, owner, {
        method: 'bank',
        amountMinor: 500,
      }),
      201,
    );
    for (const stmt of [
      sql`update goods_receipts set goods_minor = 1`,
      sql`delete from goods_receipt_lines`,
      sql`update supplier_bills set total_minor = 1`,
      sql`delete from supplier_payments`,
      sql`update purchase_order_lines set unit_price_minor = 1`,
    ])
      await expectPgError(owned.db.execute(stmt), /cannot be changed|restrict|immutable/i);
    // and the runtime role has no way to either
    await expectPgError(
      withTenant(db, ORG_A.ids.org, (tx) => tx.execute(sql`delete from goods_receipts`)),
      /permission denied/i,
    );
  });

  it('keeps one organisation out of another, and needs the permissions', async () => {
    const flour = await makeItem('Flour', 'food', 'g', 25_000_000);
    const s = await makeSupplier('Molino');
    const order = await draft(s.id, [
      {
        stockItemId: flour.id,
        unitId: flour.units[0]!.id,
        orderedMilli: 1_000,
        unitPriceMinor: 2_000,
      },
    ]);
    const other = await loginAs(ctx.app, ORG_B.ownerEmail);
    expect((await api('GET', `/purchase-orders/${order.id}`, other)).statusCode).toBe(404);
    expect((await api('POST', `/purchase-orders/${order.id}/send`, other)).statusCode).toBe(404);
    const anon = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/purchase-orders/${order.id}`,
    });
    expect(anon.statusCode).toBe(401);
    const rows = await owned.db
      .select()
      .from(schema.purchaseOrders)
      .where(eq(schema.purchaseOrders.id, order.id));
    expect(rows[0]?.status).toBe('draft');
  });
});

describe('the books and the stock agree', () => {
  it('after any run of receipts, payments and bills', async () => {
    const items = [
      await makeItem('Flour', 'food', 'g', 25_000_000),
      await makeItem('Wine', 'beverage', 'each', 6_000),
      await makeItem('Boxes', 'packaging', 'each', 100_000),
    ];
    const s = await makeSupplier('Mixed Supplies');
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            item: fc.integer({ min: 0, max: 2 }),
            ordered: fc.integer({ min: 1, max: 40 }),
            received: fc.integer({ min: 1, max: 60 }),
            price: fc.integer({ min: 1, max: 20_000 }),
            extra: fc.integer({ min: 0, max: 5_000 }),
            payPercent: fc.integer({ min: 0, max: 100 }),
          }),
          { minLength: 1, maxLength: 3 },
        ),
        async (steps) => {
          for (const st of steps) {
            const it = items[st.item]!;
            const o = await draft(s.id, [
              {
                stockItemId: it.id,
                unitId: it.units[0]!.id,
                orderedMilli: st.ordered * 500,
                unitPriceMinor: st.price,
              },
            ]);
            await ok(await sendIt(o.id));
            const r = await ok(
              await api('POST', `/purchase-orders/${o.id}/receive`, owner, {
                lines: [
                  {
                    poLineId: o.lines[0].id,
                    receivedMilli: st.received * 250,
                    unitPriceMinor: st.price,
                  },
                ],
                extraMinor: st.extra,
                complete: true,
              }),
              201,
            );
            if (r.receipt.billId && st.payPercent > 0) {
              const pay = Math.floor((r.receipt.totalMinor * st.payPercent) / 100);
              if (pay > 0)
                await ok(
                  await api('POST', `/supplier-bills/${r.receipt.billId}/payments`, owner, {
                    method: 'bank',
                    amountMinor: pay,
                  }),
                  201,
                );
            }
          }
          expect(await reconcile()).toEqual([]);
          const bills = await ok(await api('GET', `/locations/${loc}/supplier-bills`, owner));
          const owed = bills.bills.reduce(
            (x: number, b: { balanceMinor: number }) => x + b.balanceMinor,
            0,
          );
          // 0 - owed, not -owed: with nothing owed, -0 is not 0 to toBe.
          expect((await balances())['2300'] ?? 0).toBe(0 - owed);
        },
      ),
      { numRuns: 8 },
    );
  });
});
