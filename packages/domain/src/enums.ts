/** Shared enumerations. Postgres and SQLite schemas in @tably/db import these. */

export const ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'revenue', 'expense'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export const SYSTEM_ROLES = ['owner', 'manager', 'staff', 'bookkeeper', 'payroll_admin'] as const;
export type SystemRole = (typeof SYSTEM_ROLES)[number];

export const PERMISSIONS = [
  'org:manage',
  'business:manage',
  /** Type today's rate of the second currency on printed bills. */
  'currency:rate',
  'location:manage',
  'staff:manage',
  'devices:manage',
  'menu:manage',
  'ledger:read',
  'ledger:post',
  'orders:void',
  /** Give a discount above what staff may, or one typed by hand (docs/promotions-plan.md). */
  'orders:discount',
  /** Change a bill that is another waiter's, where a venue protects them (docs/phase-10-plan.md part 2). */
  'orders:change_others',
  /** Customers and guest credit: their details, limits, payments; approves a bill over a limit or on hold. */
  'customers:manage',
  /** Give up on what a guest owes (owners only). */
  'customers:write_off',
  /** Staff credit: turn it on, open accounts, limits, holds, repayments (docs/phase-9-plan.md §9). Never one's own. */
  'staff_credit:manage',
  /** Agree to move a debt to somebody else (owners only); never one asked for or owed by oneself. */
  'credit:transfer',
  /** Invoices: the list, one of them, its PDF (docs/phase-9-plan.md §7). */
  'invoices:view',
  /** Make drafts, issue, send, withdraw one for bills. */
  'invoices:manage',
  /** Credit notes (owners only): they make a debt disappear. */
  'invoices:credit',
  /** Quotations: make, send, record an answer. They book nothing. */
  'quotations:manage',
  'payments:take',
  'payments:refund',
  /** Confirm a payment a waiter took, or report a problem with it (docs/phase-10-plan.md part 3). Never one's own. */
  'payments:confirm',
  'shifts:manage',
  /** The cashier screen on the till: the open drawer's payments by method, cash in and out, and the unpaid bills. */
  'shifts:cashier',
  'reports:read',
  'reports:table_orders',
  /** What customers owed between two days, and their statements (docs/phase-9-plan.md §4). */
  'reports:customer_ledger',
  /** Unpaid supplier bills by age, and what was paid. */
  'reports:supplier_aging',
  /** Debts given up: who asked, who agreed (docs/phase-9-plan.md §6). */
  'reports:write_offs',
  /** What staff owed between two days, against account 1060. */
  'reports:staff_credit',
  /** Debts moved from one customer or colleague to another. */
  'reports:credit_transfers',
  /** Kitchen tickets printed again: who, when and why. */
  'reports:kitchen_reprints',
  'pos:use',
  /** Answer orders guests send from their table (docs/phase-8-plan.md §10). */
  'tables:answer',
  'kds:use',
  'inventory:view',
  'inventory:manage',
  'inventory:receive',
  'inventory:count',
  /** Add, rename, archive and merge the business's own stock categories (docs/phase-8-plan.md §5). */
  'inventory:categories',
  'inventory:places',
  'inventory:dashboard',
  'inventory:closing',
  'inventory:method',
  'finance:view',
  'finance:manage',
  'finance:approve',
  /** Change a posted manual entry: the opposite entry and a corrected one. */
  'finance:edit_posted',
  /** Delete a posted manual entry: the opposite entry (owners only). */
  'finance:delete_posted',
  'finance:close',
  /** The cash flow statement (docs/phase-9-plan.md §5). */
  'finance:cash_flow',
  /** Move what accounts hold to another account. */
  'finance:transfer',
  'assets:view',
  'assets:manage',
  'payroll:run',
  'time:approve',
  'staff:schedule',
  /** Change Tably's plan and the card it is paid with (owners only, phase 7 §8). */
  'billing:manage',
  /** Storefront settings, hours, publishing and the menu's online flag (owners, managers business-wide; §8). */
  'storefront:manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const OUTBOX_STATUSES = ['pending', 'sending', 'sent', 'failed'] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

export const TOKEN_TYPES = ['user', 'staff'] as const;
export type TokenType = (typeof TOKEN_TYPES)[number];

export const DEVICE_KINDS = ['terminal', 'kds', 'relay'] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];
/** Kinds paired with a code made in HQ. A Relay pairs the other way round (it shows the code). */
export const PAIRABLE_DEVICE_KINDS = ['terminal', 'kds'] as const;
