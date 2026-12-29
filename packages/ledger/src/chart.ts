import type { AccountType, AssetAccountPurpose, CashFlowKind } from '@tably/domain';

export interface ChartTemplateAccount {
  readonly code: string;
  readonly name: string;
  readonly type: AccountType;
  /** For fixed assets: found by this, not by the code. */
  readonly purpose?: AssetAccountPurpose;
  readonly cashFlow?: CashFlowKind;
}

/** What typed invoices sell, unless another account is chosen. */
export const INVOICE_ACCOUNT_CODE = '4020';

/** Where opening stock comes from: a first count, or stock on hand when an item is added. */
export const OPENING_EQUITY_CODE = '3900';

/** Starter chart of accounts for a US restaurant (sales tax collected on top of prices, USD). */
export const US_HOSPITALITY_CHART: readonly ChartTemplateAccount[] = [
  { code: '1000', name: 'Cash on hand', type: 'asset' },
  { code: '1010', name: 'Card clearing', type: 'asset' },
  { code: '1020', name: 'Cash in transit', type: 'asset' },
  { code: '1050', name: 'Owed by guests', type: 'asset' },
  { code: '1060', name: 'Owed by staff', type: 'asset' },
  { code: '1100', name: 'Bank checking account', type: 'asset' },
  { code: '1200', name: 'Inventory - food', type: 'asset' },
  { code: '1210', name: 'Inventory - beverage', type: 'asset' },
  { code: '1220', name: 'Inventory - packaging', type: 'asset' },
  {
    code: '1500',
    name: 'Equipment and furniture',
    type: 'asset',
    purpose: 'asset_cost',
    cashFlow: 'investing',
  },
  {
    code: '1590',
    name: 'Accumulated depreciation',
    type: 'asset',
    purpose: 'asset_lost',
    cashFlow: 'investing',
  },
  { code: '2100', name: 'Sales tax payable', type: 'liability' },
  { code: '2200', name: 'Tips payable', type: 'liability' },
  { code: '2300', name: 'Accounts payable', type: 'liability' },
  { code: '2410', name: 'Payroll taxes payable', type: 'liability' },
  { code: '2420', name: 'Payroll deductions payable', type: 'liability' },
  { code: '3000', name: "Owner's equity", type: 'equity' },
  { code: '3900', name: 'Opening Balance Equity', type: 'equity' },
  { code: '4000', name: 'Food sales', type: 'revenue' },
  { code: '4010', name: 'Beverage sales', type: 'revenue' },
  { code: '4020', name: 'Catering and invoices', type: 'revenue' },
  { code: '4900', name: 'Discounts given', type: 'revenue' },
  { code: '5000', name: 'Cost of sales - food', type: 'expense' },
  { code: '5010', name: 'Cost of sales - beverage', type: 'expense' },
  { code: '5020', name: 'Cost of sales - packaging', type: 'expense' },
  { code: '5100', name: 'Waste and spoilage', type: 'expense' },
  { code: '5110', name: 'Complimentary items', type: 'expense' },
  { code: '6100', name: 'Cash over/short', type: 'expense' },
  { code: '6200', name: 'Paid outs', type: 'expense' },
  { code: '6300', name: 'Cleaning and supplies', type: 'expense' },
  { code: '6400', name: 'Card processing fees', type: 'expense' },
  { code: '6500', name: 'Rent', type: 'expense' },
  { code: '6510', name: 'Utilities', type: 'expense' },
  { code: '6520', name: 'Repairs and maintenance', type: 'expense' },
  { code: '6530', name: 'Marketing and advertising', type: 'expense' },
  { code: '6540', name: 'Transport and delivery', type: 'expense' },
  { code: '6550', name: 'Licenses and permits', type: 'expense' },
  { code: '6600', name: 'Guest credit written off', type: 'expense' },
  { code: '6700', name: 'Depreciation', type: 'expense', purpose: 'asset_expense' },
  {
    code: '6710',
    name: 'Gain or loss on assets sold',
    type: 'expense',
    purpose: 'asset_result',
    cashFlow: 'investing',
  },
  { code: '7000', name: 'Wages and salaries', type: 'expense' },
  { code: '7010', name: 'Employer payroll taxes', type: 'expense' },
  { code: '7020', name: 'Employee benefits', type: 'expense' },
];

/**
 * Everyday expense categories a business starts with. Tably never posts to them by itself, so unlike the rest of the
 * chart they can be archived.
 */
export const EXPENSE_CATEGORY_CODES: readonly string[] = [
  '6500',
  '6510',
  '6520',
  '6530',
  '6540',
  '6550',
];

/**
 * Accounts only Tably's own flows may post to (phase 5 decision 5): card clearing and cash in transit (cleared by
 * settlements and deposits), what guests and staff owe (bills put on their accounts), inventory (stock movements), what fixed assets have lost (the register) and tips payable (tip payouts). Manual entries cannot touch
 * them, and HQ cannot rename or archive them, so their reconciliations stay meaningful.
 */
export const SYSTEM_ACCOUNT_CODES: readonly string[] = [
  '1010',
  '1020',
  '1050',
  '1060',
  '1200',
  '1210',
  '1220',
  '1590',
  '2200',
];

/** Whether only Tably posts to an account: its own mark says so, else its code. */
export const isSystemAccount = (a: { code: string; isSystem?: boolean | undefined }): boolean =>
  a.isSystem ?? SYSTEM_ACCOUNT_CODES.includes(a.code);
