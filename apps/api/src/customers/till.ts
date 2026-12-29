import { schema } from '@tably/db/pg';
import { phoneKey, type CurrencyCode } from '@tably/domain';
import { guestCreditPaymentEntry } from '@tably/ledger';
import { and, eq, isNull } from 'drizzle-orm';
import type { Tx } from '../db';
import type { LedgerService } from '../ledger/ledger-service';
import type { DrawerRef } from '../ledger/postings';
import { lockCustomers, owedCodes } from './accounts';

const { customers, guestCreditEntries } = schema;

/** Who has this phone number already; adding customers to a business waits its turn from here on. */
export async function customerWithPhone(tx: Tx, businessId: string, phone: string) {
  await lockCustomers(tx, businessId);
  const rows = await tx
    .select()
    .from(customers)
    .where(and(eq(customers.businessId, businessId), isNull(customers.erasedAt)));
  return rows.find((c) => c.phone && phoneKey(c.phone) === phoneKey(phone)) ?? null;
}

/** Somebody added at the till: a name and a phone number they agreed to give, no account (that is HQ's to open). */
export async function addTillCustomer(
  tx: Tx,
  c: {
    id: string;
    orgId: string;
    businessId: string;
    name: string;
    phone: string;
    consentOn: string;
    addedByName: string;
  },
): Promise<void> {
  await tx.insert(customers).values(c);
}

/**
 * Cash a guest or a member of staff paid at the till towards what they owe: the record on their account, under the cash movement's id, and its
 * entry (Dr cash on hand, Cr owed by guests or by staff) instead of the "cash from the safe" a drawer posts by itself. The id, the
 * event's number and the entry's source each allow it once. The caller holds the account.
 *
 * The cash is in the drawer, so this never refuses: more than was owed (a Relay that had not heard of another payment)
 * leaves the guest in credit, and a day in a locked month posts on the first open one.
 */
export async function postDrawerCredit(
  tx: Tx,
  ledger: LedgerService,
  input: {
    shift: DrawerRef;
    currency: string;
    movementId: string;
    customerId: string;
    amountMinor: number;
    byName: string;
    entryDate: string;
  },
): Promise<void> {
  const { shift, amountMinor, entryDate } = input;
  await tx.insert(guestCreditEntries).values({
    id: input.movementId,
    orgId: shift.orgId,
    businessId: shift.businessId,
    locationId: shift.locationId,
    customerId: input.customerId,
    kind: 'payment',
    method: 'cash',
    entryDate,
    amountMinor,
    cashMovementId: input.movementId,
    byName: input.byName,
  });
  const code = await ledger.accountsByCode(tx, shift.businessId);
  await ledger.postInTx(
    tx,
    guestCreditPaymentEntry({
      orgId: shift.orgId,
      businessId: shift.businessId,
      locationId: shift.locationId,
      entryDate,
      currency: input.currency as CurrencyCode,
      id: input.movementId,
      amountMinor,
      owedAccountId: code((await owedCodes(tx, [input.customerId])).get(input.customerId)!),
      paidIntoAccountId: code('1000'),
    }),
    { late: true },
  );
}
