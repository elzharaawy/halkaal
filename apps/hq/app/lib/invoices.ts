import {
  BILL_LINE_PROBLEM,
  parseMajor,
  toMajor,
  workOutInvoiceLine,
  type InvoiceLine,
  type InvoiceLineInput,
  type InvoiceOptions,
  type InvoiceRow,
  type InvoiceState,
} from '@tably/domain';
import type { BadgeTone } from '@tably/ui';
import { rateText, readRate, readUnits, unitsText } from './purchasing';

export const INVOICE_TONE: Record<InvoiceState, BadgeTone> = {
  draft: 'neutral',
  to_pay: 'info',
  late: 'danger',
  paid: 'success',
  credited: 'neutral',
  document: 'neutral',
  withdrawn: 'neutral',
  discarded: 'neutral',
};

export const countOf = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "13 days late", or the state's own name. */
export const stateText = (i: Pick<InvoiceRow, 'state' | 'daysLate'>, label: string) =>
  i.state === 'late' ? `${countOf(i.daysLate, 'day')} late` : label;

/** The choice "No tax" of a line; '' = not chosen yet. */
export const NO_TAX = 'none';

/** A line as it is typed. */
export interface InvoiceLineText {
  description: string;
  accountId: string;
  qty: string;
  price: string;
  /** "10%" or "5.00". */
  discount: string;
  taxId: string;
}

/** A saved line, back in the form. An account or a rate no longer in use has to be chosen again. */
export const lineText = (
  l: Pick<
    InvoiceLine,
    | 'description'
    | 'accountId'
    | 'qtyMilli'
    | 'unitPriceMinor'
    | 'discountPpm'
    | 'discountMinor'
    | 'taxCategoryId'
  >,
  options: Pick<InvoiceOptions, 'accounts' | 'taxes'>,
): InvoiceLineText => ({
  description: l.description,
  accountId: options.accounts.some((a) => a.id === l.accountId) ? l.accountId : '',
  qty: unitsText(l.qtyMilli),
  price: toMajor(l.unitPriceMinor),
  discount:
    l.discountPpm !== null
      ? `${rateText(l.discountPpm)}%`
      : l.discountMinor > 0
        ? toMajor(l.discountMinor)
        : '',
  taxId:
    l.taxCategoryId === null
      ? NO_TAX
      : options.taxes.some((t) => t.id === l.taxCategoryId)
        ? l.taxCategoryId
        : '',
});

/** What the line comes to, and what the API gets; `problem` says what is still missing or wrong. */
export function readInvoiceLine(
  t: InvoiceLineText,
  taxes: InvoiceOptions['taxes'],
  noTax: boolean,
):
  | {
      line: InvoiceLineInput;
      worked: ReturnType<typeof workOutInvoiceLine>;
      ratePpm: number;
      problem: null;
    }
  | { problem: string } {
  const description = t.description.trim();
  if (!description) return { problem: 'Say what it is' };
  if (!t.accountId) return { problem: 'Choose an account' };
  const qtyMilli = readUnits(t.qty);
  if (!qtyMilli) return { problem: 'Enter a quantity, like 4 or 1.5' };
  const unitPriceMinor = parseMajor(t.price);
  if (unitPriceMinor === null || unitPriceMinor < 0)
    return { problem: 'Enter a price, like 12.50' };
  const typed = t.discount.trim();
  const isShare = typed.endsWith('%');
  const discountPpm = isShare ? readRate(typed) : null;
  const discountMinor = isShare || !typed ? null : parseMajor(typed);
  if (typed && discountPpm === null && (discountMinor === null || discountMinor < 0))
    return { problem: 'Enter a discount as 10% or 5.00' };
  const rate = taxes.find((x) => x.id === t.taxId);
  if (!rate && t.taxId !== NO_TAX) return { problem: 'Choose a tax rate' };
  const ratePpm = rate?.ratePpm ?? 0;
  const line = {
    description,
    accountId: t.accountId,
    qtyMilli,
    unitPriceMinor,
    discountPpm,
    discountMinor,
    taxCategoryId: rate?.id ?? null,
  };
  const worked = workOutInvoiceLine({ ...line, taxRatePpm: ratePpm }, noTax);
  if (worked.problem) return { problem: BILL_LINE_PROBLEM[worked.problem] };
  return { line, worked, ratePpm, problem: null };
}
