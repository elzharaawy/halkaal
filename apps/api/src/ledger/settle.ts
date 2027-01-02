import type { Order } from '@tably/domain';
import type { Tx } from '../db';
import { deductForSale } from '../stock/deduct';
import type { LedgerService } from './ledger-service';
import { postSale, type OrderRef } from './postings';

/**
 * A bill that just closed with nothing left to pay: its sale is posted and its ingredients leave stock (a stock
 * problem never stops the sale). What was given free is no sale: a bill that is free as a whole posts no sale and no
 * sales tax, only what its ingredients cost.
 */
export async function settleBill(
  tx: Tx,
  ledger: LedgerService,
  row: OrderRef,
  order: Order,
  /** When it closed: the recipes in force then are used. */
  at: Date,
  entryDate: string,
): Promise<void> {
  if (order.totalMinor > 0) await postSale(tx, ledger, row, order, entryDate);
  await deductForSale(tx, ledger, row, order, at, entryDate);
}
