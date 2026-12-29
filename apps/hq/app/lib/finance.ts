import {
  ACCOUNT_TYPE_LABEL,
  dayCell,
  filesTotal,
  journalEntryLabel,
  journalSourceLabel,
  moneyCell,
  rowOf,
  sideCell,
  totalRow,
  type GeneralLedger,
  type JournalEntryDetail,
  type JournalList,
  type ReportTable,
  type TrialBalanceReport,
} from '@tably/domain';
import { formatMoney } from './money';
import { rangeDays } from './sales-report';

/** Range chips of the finance pages (design `05 finance/general-ledger`). */
export const FINANCE_RANGES = [
  { key: 'month', label: 'This month' },
  { key: 'last-month', label: 'Last month' },
  { key: 'year', label: 'This year' },
  { key: 'custom', label: 'Custom…' },
] as const;
export type FinanceRange = (typeof FINANCE_RANGES)[number]['key'];

export const financeRangeOf = (v: string | null): FinanceRange =>
  FINANCE_RANGES.some((r) => r.key === v) ? (v as FinanceRange) : 'month';

/** The days of a range chip, `today` being the location's trading day now. "This year" is the calendar year. */
export function financeDays(
  range: FinanceRange,
  today: string,
  custom: { from: string | null; to: string | null },
): { from: string; to: string } {
  if (range === 'year') return { from: `${today.slice(0, 4)}-01-01`, to: today };
  return rangeDays(range, today, custom);
}

/** Debit / credit cells: blank for zero. */
export const side = (v: number) => (v === 0 ? '' : formatMoney(v));

/** A balance on the account's normal side; a balance on the other side in parentheses. */
export const balance = (v: number) => (v < 0 ? `(${formatMoney(-v)})` : formatMoney(v));

/** Tone of a journal source pill (design: sale grey, refund red, payouts blue). */
export function sourceTone(
  type: string | null,
): 'neutral' | 'danger' | 'info' | 'warning' | 'success' {
  switch (type) {
    case 'refund':
    case 'credit_note':
    case 'stock_waste':
    case 'stock_shortfall':
      return 'danger';
    case null:
    case 'manual':
      return 'warning';
    case 'goods_receipt':
    case 'supplier_bill':
    case 'supplier_payment':
    case 'supplier_credit':
      return 'info';
    case 'stock_opening':
    case 'stock_item_opening':
    case 'stock_count':
      return 'success';
    default:
      return 'neutral';
  }
}

/** Where HQ shows the record behind an entry, or null when HQ has no page for it. */
export function sourcePath(d: Pick<JournalEntryDetail, 'entry' | 'source'>): string | null {
  const { entry, source } = d;
  if (!source) return null;
  const day = new URLSearchParams({ range: 'custom', from: entry.entryDate, to: entry.entryDate });
  if (entry.locationId) day.set('location', entry.locationId);
  switch (entry.sourceType) {
    case 'order':
      return `/reports/sales?${day.toString()}`;
    case 'refund':
      day.set('kind', 'refund');
      return `/reports/operations/voids?${day.toString()}`;
    // A credit note's record is the invoice it corrects.
    case 'invoice':
    case 'credit_note':
      return source.refId ? `/invoices/${source.refId}` : '/invoices';
    case 'goods_receipt':
      return source.refId ? `/purchasing/${source.refId}` : '/purchasing';
    case 'supplier_bill':
    case 'supplier_payment':
    case 'supplier_credit':
      return '/purchasing/bills';
    case 'stock_opening':
    case 'stock_count':
      return source.refId ? `/inventory/counts/${source.refId}` : '/inventory/counts';
    case 'stock_item_opening':
      return source.refId ? `/inventory/${source.refId}` : '/inventory';
    case 'stock_waste':
      return '/inventory/waste';
    case 'stock_to_kitchen':
    case 'stock_from_kitchen':
      return '/inventory/places';
    case 'stock_audit':
      return source.refId ? `/inventory/counts/${source.refId}` : '/inventory/closing';
    case 'stock_method_put_back':
    case 'stock_method_change':
      return '/settings/inventory-method';
    case 'stock_sale':
    case 'stock_shortfall':
    case 'stock_return':
    case 'stock_rerun':
      return '/inventory/attention';
    case 'manual':
      return source.refId ? `/finance/manual/${source.refId}` : null;
    case 'shift_takings':
    case 'bank_deposit':
    case 'card_settlement':
      return '/finance/bank';
    case 'fixed_asset':
    case 'fixed_asset_undo':
    case 'asset_disposal':
      return source.refId ? `/finance/assets/${source.refId}` : '/finance/assets';
    case 'depreciation':
      return '/finance/assets';
    case 'expense':
      return `/finance/expenses?${day.toString()}`;
    case 'tax_payment':
      return '/finance/sales-tax';
    case 'tip_payout':
      return `/finance/tips${entry.locationId ? `?location=${entry.locationId}` : ''}`;
    default:
      return null;
  }
}

export function ledgerTables(gl: GeneralLedger): ReportTable[] {
  return [
    {
      title: 'General ledger',
      head: ['Date', 'Entry', 'Source', 'Description', 'Location', 'Debit', 'Credit', 'Balance'],
      rows: [
        rowOf('', '', '', 'Opening balance', '', '', '', moneyCell(gl.openingMinor)),
        ...[...gl.rows]
          .reverse()
          .map((r) =>
            rowOf(
              dayCell(r.entryDate),
              r.ref,
              journalSourceLabel(r.sourceType),
              r.memo ? `${r.description} · ${r.memo}` : r.description,
              r.locationName ?? '',
              sideCell(r.debitMinor),
              sideCell(r.creditMinor),
              moneyCell(r.balanceMinor),
            ),
          ),
        totalRow(
          '',
          '',
          '',
          'Closing balance',
          '',
          moneyCell(gl.debitMinor),
          moneyCell(gl.creditMinor),
          moneyCell(gl.closingMinor),
        ),
      ],
    },
  ];
}

export function trialBalanceTables(tb: TrialBalanceReport): ReportTable[] {
  return [
    {
      title: 'Trial balance',
      head: ['Code', 'Account', 'Type', 'Debit', 'Credit'],
      rows: [
        ...tb.rows.map((r) =>
          rowOf(
            r.code,
            r.name,
            ACCOUNT_TYPE_LABEL[r.type],
            sideCell(r.debitMinor),
            sideCell(r.creditMinor),
          ),
        ),
        totalRow('', 'Total', '', moneyCell(tb.totalDebitMinor), moneyCell(tb.totalCreditMinor)),
      ],
    },
  ];
}

export function journalTables(j: JournalList): ReportTable[] {
  return [
    {
      title: 'Journal',
      head: ['Date', 'Entry', 'Source', 'Description', 'Location', 'Amount'],
      rows: [
        ...j.entries.map((e) =>
          rowOf(
            dayCell(e.entryDate),
            e.ref,
            journalEntryLabel(e),
            e.description,
            e.locationName ?? '',
            moneyCell(e.totalMinor),
          ),
        ),
        filesTotal(
          'Total',
          '',
          '',
          '',
          '',
          moneyCell(j.entries.reduce((n, e) => n + e.totalMinor, 0)),
        ),
      ],
    },
  ];
}
