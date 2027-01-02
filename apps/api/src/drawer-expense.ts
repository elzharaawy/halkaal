import { schema } from '@tably/db/pg';
import {
  isDrawerExpenseAccount,
  type CurrencyCode,
  type DrawerExpenseCategory,
} from '@tably/domain';
import { expenseEntry } from '@tably/ledger';
import { and, asc, eq } from 'drizzle-orm';
import type { Tx } from './db';
import type { LedgerService } from './ledger/ledger-service';
import type { DrawerRef } from './ledger/postings';

const { accounts, expenses } = schema;

/** The categories staff can put cash from the drawer on, in the chart's order. */
export async function drawerExpenseCategories(
  tx: Tx,
  businessId: string,
): Promise<DrawerExpenseCategory[]> {
  const rows = await tx
    .select()
    .from(accounts)
    .where(and(eq(accounts.businessId, businessId), eq(accounts.type, 'expense')))
    .orderBy(asc(accounts.code));
  return rows.filter(isDrawerExpenseAccount).map((a) => ({ id: a.id, name: a.name }));
}

/**
 * An expense paid with cash from a drawer on a terminal: the record HQ's Expenses page lists (under the cash movement's
 * id, so it is there once) and its entry (Dr the category, Cr cash on hand) instead of the drawer's "Paid outs".
 *
 * The cash has left the drawer, so this never refuses: a category archived in HQ since (a Relay may be days behind)
 * goes to "Paid outs" (6200) with its name in the note, and a day in a locked month posts on the first open one.
 */
export async function postDrawerExpense(
  tx: Tx,
  ledger: LedgerService,
  input: {
    shift: DrawerRef;
    currency: string;
    movementId: string;
    amountMinor: number;
    accountId: string;
    note: string | null;
    byName: string;
    entryDate: string;
  },
): Promise<void> {
  const { shift } = input;
  const byCode = await ledger.accountsByCode(tx, shift.businessId);
  const [asked] = await tx
    .select()
    .from(accounts)
    .where(and(eq(accounts.id, input.accountId), eq(accounts.businessId, shift.businessId)));
  const usable = asked !== undefined && isDrawerExpenseAccount(asked);
  const note = usable
    ? input.note
    : [asked?.name ?? 'Unknown category', input.note].filter(Boolean).join(' · ');
  const accountId = usable ? asked.id : byCode('6200');
  await tx.insert(expenses).values({
    id: input.movementId,
    orgId: shift.orgId,
    businessId: shift.businessId,
    locationId: shift.locationId,
    entryDate: input.entryDate,
    byName: input.byName,
    accountId,
    amountMinor: input.amountMinor,
    paidFrom: 'drawer',
    note,
    cashMovementId: input.movementId,
  });
  await ledger.postInTx(
    tx,
    expenseEntry({
      orgId: shift.orgId,
      businessId: shift.businessId,
      locationId: shift.locationId,
      entryDate: input.entryDate,
      currency: input.currency as CurrencyCode,
      expenseId: input.movementId,
      amountMinor: input.amountMinor,
      description: note || (asked?.name ?? 'Paid out'),
      expenseAccountId: accountId,
      paidFromAccountId: byCode('1000'),
    }),
    { late: true },
  );
}
