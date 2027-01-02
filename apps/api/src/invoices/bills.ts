import { schema } from '@tably/db/pg';
import { partOnAccount, type TaxPart, type UninvoicedBills } from '@tably/domain';
import { eq, inArray } from 'drizzle-orm';
import { conflict } from '../authz';
import { idsOf, loadAccounts, type AccountBill } from '../customers/accounts';
import type { Tx } from '../db';
import { loadOrders } from '../routes/orders';
import { billsOnInvoices } from './customer';

/** Bills on an account, for an invoice that lists them: what of each is on it, before tax and per rate. */

const { orderLines, orders, refundLines } = schema;

/** Net and tax per rate of bills as they stand: voids left out, refunds taken off. */
async function taxPartsOf(tx: Tx, orderIds: readonly string[]): Promise<Map<string, TaxPart[]>> {
  if (orderIds.length === 0) return new Map();
  const rows = await tx
    .select()
    .from(orders)
    .where(inArray(orders.id, [...orderIds]));
  const back = await tx
    .select({
      orderId: orderLines.orderId,
      ratePpm: orderLines.taxRatePpm,
      netMinor: refundLines.netMinor,
      taxMinor: refundLines.taxMinor,
    })
    .from(refundLines)
    .innerJoin(orderLines, eq(orderLines.id, refundLines.orderLineId))
    .where(inArray(orderLines.orderId, [...orderIds]));
  return new Map(
    (await loadOrders(tx, rows)).map((o) => {
      const byRate = new Map<number, TaxPart>();
      const add = (ratePpm: number, netMinor: number, taxMinor: number) => {
        const p = byRate.get(ratePpm) ?? { ratePpm, netMinor: 0, taxMinor: 0 };
        p.netMinor += netMinor;
        p.taxMinor += taxMinor;
        byRate.set(ratePpm, p);
      };
      for (const l of o.lines) if (l.status !== 'void') add(l.taxRatePpm, l.netMinor, l.taxMinor);
      for (const r of back) if (r.orderId === o.id) add(r.ratePpm, 0 - r.netMinor, 0 - r.taxMinor);
      return [o.id, [...byRate.values()].sort((x, y) => y.ratePpm - x.ratePpm)];
    }),
  );
}

export type PaperBill = Omit<
  typeof schema.invoiceBills.$inferInsert,
  'invoiceId' | 'orgId' | 'customerId' | 'live'
>;

const onAccount = (b: AccountBill) => b.chargedMinor - b.refundedMinor;
/** A closed bill, with something of it on the account. A debt moved here is somebody else's bill. */
const canBeListed = (b: AccountBill) =>
  b.invoice === null && b.movedFrom === null && !b.billOpen && onAccount(b) > 0;

async function paperOf(tx: Tx, bills: readonly AccountBill[]): Promise<PaperBill[]> {
  const parts = await taxPartsOf(
    tx,
    bills.map((b) => b.orderId),
  );
  return bills.map((b) => ({
    orderId: b.orderId,
    orderNumber: b.orderNumber!,
    day: b.day,
    locationName: b.locationName,
    dueOn: b.dueOn,
    totalMinor: onAccount(b),
    ...partOnAccount(parts.get(b.orderId) ?? [], onAccount(b)),
  }));
}

/** These bills of a customer (the one kept, after a merge) as they go on paper; none may be on another invoice. */
export async function listBills(
  tx: Tx,
  businessId: string,
  customerId: string,
  orderIds: readonly string[],
): Promise<PaperBill[]> {
  const account = (await loadAccounts(tx, businessId, [customerId])).get(customerId);
  const mine = new Map((account?.bills ?? []).map((b) => [b.orderId, b]));
  const taken = await billsOnInvoices(tx, await idsOf(tx, customerId));
  const bills = orderIds.map((id) => {
    const b = mine.get(id);
    if (!b || !canBeListed(b))
      throw conflict(
        b?.billOpen
          ? `Bill #${b.orderNumber} is still open: close it first`
          : 'One of these bills is not on this account any more: look again',
        'NOT_ON_ACCOUNT',
      );
    const on = taken.get(id);
    if (on) throw conflict(`Bill #${b.orderNumber} is on ${on.number} already`, 'ALREADY_INVOICED');
    return b;
  });
  bills.sort((a, b) => a.day.localeCompare(b.day) || a.at.localeCompare(b.at));
  return paperOf(tx, bills);
}

/** Closed bills on the account that no invoice lists yet, newest first. */
export async function uninvoicedBills(
  tx: Tx,
  businessId: string,
  customerId: string,
): Promise<UninvoicedBills> {
  const account = (await loadAccounts(tx, businessId, [customerId])).get(customerId);
  const taken = await billsOnInvoices(tx, await idsOf(tx, customerId));
  const bills = (account?.bills ?? [])
    .filter((b) => canBeListed(b) && !taken.has(b.orderId))
    .sort((a, b) => b.day.localeCompare(a.day) || b.at.localeCompare(a.at))
    .slice(0, 200);
  return {
    bills: (await paperOf(tx, bills)).map((b) => ({
      orderId: b.orderId,
      orderNumber: b.orderNumber,
      day: b.day,
      locationName: b.locationName,
      dueOn: b.dueOn,
      netMinor: b.netMinor,
      taxMinor: b.taxMinor,
      totalMinor: b.totalMinor,
    })),
  };
}
