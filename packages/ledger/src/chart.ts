import type { AccountType } from '@tably/domain';

export interface ChartTemplateAccount {
  readonly code: string;
  readonly name: string;
  readonly type: AccountType;
}

/** Starter chart of accounts for a UK hospitality business (VAT registered, GBP). */
export const UK_HOSPITALITY_CHART: readonly ChartTemplateAccount[] = [
  { code: '1000', name: 'Cash on hand', type: 'asset' },
  { code: '1010', name: 'Card clearing', type: 'asset' },
  { code: '1100', name: 'Bank current account', type: 'asset' },
  { code: '1200', name: 'Inventory - food', type: 'asset' },
  { code: '1210', name: 'Inventory - beverage', type: 'asset' },
  { code: '1300', name: 'VAT input (recoverable)', type: 'asset' },
  { code: '2100', name: 'VAT output', type: 'liability' },
  { code: '2200', name: 'Tips payable', type: 'liability' },
  { code: '2300', name: 'Trade creditors', type: 'liability' },
  { code: '3000', name: "Owner's equity", type: 'equity' },
  { code: '4000', name: 'Food sales', type: 'revenue' },
  { code: '4010', name: 'Beverage sales', type: 'revenue' },
  { code: '5000', name: 'Cost of sales - food', type: 'expense' },
  { code: '5010', name: 'Cost of sales - beverage', type: 'expense' },
  { code: '5100', name: 'Waste and spoilage', type: 'expense' },
];
