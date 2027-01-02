import type { JournalEntryDraft } from './types';
import { refundEntry, saleEntry, type SaleInput, type SaleLine } from './sale';

/*
 * Typed invoices (docs/phase-9-plan.md §7.4). Issuing one is a sale put on the customer's account, a credit note its
 * mirror; both are built like the till's, so they balance under the same rules. The customer is not named: entries stay
 * for good, and a customer's details can be deleted on request. An invoice for bills already on the account posts nothing.
 */

export interface InvoiceEntryInput extends Pick<
  SaleInput,
  'orgId' | 'businessId' | 'entryDate' | 'currency' | 'taxAccountId'
> {
  readonly locationId: string;
  /** The invoice, or the credit note. */
  readonly id: string;
  /** "INV-000001". */
  readonly number: string;
  /** 1050 Owed by guests. */
  readonly owedAccountId: string;
  /** Net after any discount: that is the agreed price, not a discount given at the till. */
  readonly lines: readonly SaleLine[];
}

const saleOf = (i: InvoiceEntryInput) => ({
  ...i,
  orderId: i.id,
  orderLabel: i.number,
  tenders: [
    {
      accountId: i.owedAccountId,
      amountMinor: i.lines.reduce((n, l) => n + l.netMinor + l.taxMinor, 0),
    },
  ],
});

/** Debit what guests owe; credit sales per line's account, and sales tax payable. */
export const invoiceEntry = (i: InvoiceEntryInput): JournalEntryDraft => ({
  ...saleEntry(saleOf(i)),
  description: `Invoice ${i.number}`,
  sourceType: 'invoice',
});

/** The mirror, for what is given back. `invoiceNumber`: the one it corrects. */
export const creditNoteEntry = (
  i: InvoiceEntryInput & { readonly invoiceNumber: string },
): JournalEntryDraft => ({
  ...refundEntry({ ...saleOf(i), refundId: i.id, refundLabel: i.number }),
  description: `Credit note ${i.number} for ${i.invoiceNumber}`,
  sourceType: 'credit_note',
});
