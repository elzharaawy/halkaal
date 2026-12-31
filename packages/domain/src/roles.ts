import { z } from 'zod';
import { PERMISSIONS, SYSTEM_ROLES, type Permission } from './enums';
import { uuidSchema } from './schemas';

/*
 * Roles: the five that come with Tably never change; owners add their own by copying one and choosing what it may do.
 * Nobody gives more access than they have, and only an owner is an owner (`org:manage` is in no role made here).
 */

/** Makes somebody an owner: adding owners and roles. Never in a role made by copying. */
export const OWNER_ONLY_PERMISSIONS: readonly Permission[] = ['org:manage'];

/** Kept in the list but asked for by no route: not shown, and never a reason to refuse somebody a role. */
export const UNUSED_PERMISSIONS: readonly Permission[] = ['ledger:read', 'ledger:post', 'kds:use'];

/** What a role may do, as people choose it. Every permission is here, or in one of the two lists above. */
export const PERMISSION_GROUPS: readonly {
  label: string;
  items: readonly { key: Permission; label: string; hint?: string }[];
}[] = [
  {
    label: 'On the tablets',
    items: [
      { key: 'pos:use', label: 'Use the tablets', hint: 'Orders, tables, the open drawer' },
      { key: 'tables:answer', label: 'Accept and reject orders from the table' },
      { key: 'payments:take', label: 'Take payments' },
      { key: 'orders:void', label: 'Void items and give them free' },
      { key: 'orders:discount', label: 'Give discounts above the staff limit' },
      {
        key: 'orders:change_others',
        label: 'Change another waiter’s bill',
        hint: 'Matters where a location protects them',
      },
      { key: 'payments:refund', label: 'Refund bills' },
      {
        key: 'shifts:manage',
        label: 'Run the cash drawer',
        hint: 'Cash out, recounts, differences, X reports, closing it from HQ',
      },
      {
        key: 'shifts:cashier',
        label: 'See the cashier screen and its totals',
        hint: 'Also what the drawer should hold before it is counted',
      },
      {
        key: 'payments:confirm',
        label: 'Confirm a payment a waiter took',
        hint: 'Matters where a location checks payments; never their own',
      },
    ],
  },
  {
    label: 'Customers',
    items: [
      { key: 'customers:manage', label: 'Customers and guest credit' },
      {
        key: 'customers:write_off',
        label: 'Agree to write-offs and pay credit back',
        hint: 'Whole business only; nobody agrees to their own',
      },
      {
        key: 'credit:transfer',
        label: 'Agree to move a debt to somebody else',
        hint: 'Whole business only; nobody agrees to their own',
      },
      { key: 'invoices:view', label: 'See and download invoices' },
      { key: 'invoices:manage', label: 'Make, issue and send invoices' },
      {
        key: 'invoices:credit',
        label: 'Credit notes',
        hint: 'Give back what an invoice asked for',
      },
      {
        key: 'quotations:manage',
        label: 'Make and send quotations',
        hint: 'A yes makes a draft invoice',
      },
    ],
  },
  {
    label: 'Menu and storefront',
    items: [
      { key: 'menu:manage', label: 'Menu, prices and discounts list' },
      { key: 'storefront:manage', label: 'Storefront and QR codes' },
    ],
  },
  {
    label: 'Inventory and purchasing',
    items: [
      { key: 'inventory:view', label: 'See stock, orders and bills' },
      { key: 'inventory:dashboard', label: 'See the inventory dashboard' },
      { key: 'inventory:closing', label: 'Daily closing: count places at the end of the day' },
      { key: 'inventory:method', label: 'Change how food cost reaches the books' },
      { key: 'inventory:receive', label: 'Receive deliveries, log waste, transfer stock' },
      { key: 'inventory:count', label: 'Count stock' },
      { key: 'inventory:manage', label: 'Change items, recipes, suppliers, orders and bills' },
      { key: 'inventory:categories', label: 'Change stock categories' },
      { key: 'inventory:places', label: 'Change storage places' },
    ],
  },
  {
    label: 'Reports and finance',
    items: [
      { key: 'reports:read', label: 'See sales and staff reports' },
      { key: 'reports:table_orders', label: 'See who answered orders from the table' },
      {
        key: 'reports:customer_ledger',
        label: 'See the customer ledger and statements',
        hint: 'Whole business only',
      },
      { key: 'reports:supplier_aging', label: 'See supplier bills by age' },
      {
        key: 'reports:write_offs',
        label: 'See the write-off register',
        hint: 'Whole business only',
      },
      {
        key: 'reports:staff_credit',
        label: 'See the staff credit report',
        hint: 'Whole business only',
      },
      {
        key: 'reports:credit_transfers',
        label: 'See debts moved to somebody else',
        hint: 'Whole business only',
      },
      { key: 'reports:kitchen_reprints', label: 'See kitchen tickets printed again' },
      { key: 'finance:view', label: 'See the books', hint: 'Whole business only' },
      { key: 'finance:manage', label: 'Record expenses, banking and journal entries' },
      { key: 'finance:approve', label: 'Approve journal entries' },
      {
        key: 'finance:edit_posted',
        label: 'Change posted entries',
        hint: 'Journal entries typed by hand; whole business only',
      },
      {
        key: 'finance:delete_posted',
        label: 'Delete posted entries',
        hint: 'Journal entries typed by hand; whole business only',
      },
      { key: 'finance:close', label: 'Lock and unlock months' },
      {
        key: 'finance:cash_flow',
        label: 'See the cash flow statement',
        hint: 'Whole business only',
      },
      {
        key: 'finance:transfer',
        label: 'Transfer balances between accounts',
        hint: 'Whole business only',
      },
      {
        key: 'assets:view',
        label: 'See the register of fixed assets',
        hint: 'What was bought, and what is left of its value. Whole business only',
      },
      {
        key: 'assets:manage',
        label: 'Add, sell and undo fixed assets',
        hint: 'Posts in the books. Whole business only',
      },
    ],
  },
  {
    label: 'Staff',
    items: [
      {
        key: 'staff:manage',
        label: 'Add and change staff',
        hint: 'Only with roles that can do no more than this one',
      },
      { key: 'staff:schedule', label: 'Plan the rota' },
      { key: 'time:approve', label: 'Approve timesheets and leave' },
      { key: 'payroll:run', label: 'Pay rates, leave policies and payroll' },
      {
        key: 'staff_credit:manage',
        label: 'Staff credit: accounts, limits and repayments',
        hint: 'Whole business only; never their own account',
      },
    ],
  },
  {
    label: 'Setup',
    items: [
      { key: 'location:manage', label: 'Locations, tables and labour rules' },
      { key: 'devices:manage', label: 'Tablets, printers and the Relay' },
      { key: 'business:manage', label: 'Business details and receipts' },
      { key: 'currency:rate', label: 'Rate of the second currency on bills' },
      { key: 'billing:manage', label: "Tably's plan and billing" },
    ],
  },
];

export const permissionLabel = (key: string): string =>
  PERMISSION_GROUPS.flatMap((g) => g.items).find((p) => p.key === key)?.label ?? key;

/** What a permission is of no use without. */
export const PERMISSION_NEEDS: Partial<Record<Permission, Permission>> = {
  'payments:take': 'pos:use',
  'tables:answer': 'pos:use',
  'orders:change_others': 'pos:use',
  'shifts:cashier': 'pos:use',
  'payments:confirm': 'pos:use',
  'reports:table_orders': 'reports:read',
  'customers:write_off': 'customers:manage',
  'invoices:manage': 'invoices:view',
  'invoices:credit': 'invoices:view',
  'inventory:receive': 'inventory:view',
  'inventory:count': 'inventory:view',
  'inventory:manage': 'inventory:view',
  'inventory:categories': 'inventory:view',
  'inventory:places': 'inventory:view',
  'inventory:dashboard': 'inventory:view',
  'inventory:closing': 'inventory:count',
  'inventory:method': 'inventory:view',
  'finance:manage': 'finance:view',
  'finance:approve': 'finance:view',
  'finance:edit_posted': 'finance:view',
  'finance:delete_posted': 'finance:view',
  'finance:close': 'finance:view',
  'finance:cash_flow': 'finance:view',
  'finance:transfer': 'finance:view',
  'assets:manage': 'assets:view',
};

/** The permissions with everything they need, in the usual order, each once. */
export function withNeeded(permissions: readonly string[]): Permission[] {
  const all = new Set<string>(permissions);
  for (const p of permissions) {
    const need = PERMISSION_NEEDS[p as Permission];
    if (need) all.add(need);
  }
  return PERMISSIONS.filter((p) => all.has(p));
}

/** What a role may do that this person may not: with anything here, they cannot give it or change who has it. */
export const beyondAccess = (role: readonly string[], mine: readonly string[]): readonly string[] =>
  role.filter((p) => !mine.includes(p) && !(UNUSED_PERMISSIONS as readonly string[]).includes(p));

/** Who a manager's PIN can speak for on the tablets. */
export const APPROVAL_PERMISSIONS = [
  'orders:void',
  'orders:discount',
  'orders:change_others',
  'customers:manage',
  'payments:refund',
  'shifts:manage',
] as const satisfies readonly Permission[];
export type ApprovalPermission = (typeof APPROVAL_PERMISSIONS)[number];
export const approvalsOf = (permissions: readonly string[]): ApprovalPermission[] =>
  APPROVAL_PERMISSIONS.filter((p) => permissions.includes(p));

const roleName = z.string().trim().min(2).max(40);
const chosen = z
  .array(z.enum(PERMISSIONS))
  .max(PERMISSIONS.length)
  .refine((p) => p.some((x) => !UNUSED_PERMISSIONS.includes(x)), 'Choose what the role may do');

export const createRoleSchema = z.object({
  name: roleName,
  copyOf: z.enum(SYSTEM_ROLES),
  permissions: chosen,
});
export type CreateRole = z.infer<typeof createRoleSchema>;
export const updateRoleSchema = z.object({ name: roleName, permissions: chosen });
export type UpdateRole = z.infer<typeof updateRoleSchema>;

export const roleSchema = z.object({
  id: uuidSchema,
  key: z.string(),
  name: z.string(),
  /** One of the five: never changes. */
  isSystem: z.boolean(),
  /** The name of the role it was copied from. */
  copiedFrom: z.string().nullable(),
  permissions: z.array(z.string()),
  /** People who have it, also those who cannot sign in any more. */
  people: z.number().int(),
  /** The signed-in person may give it: it does nothing they may not do themselves. */
  canGive: z.boolean(),
  updatedByName: z.string().nullable(),
});
export type Role = z.infer<typeof roleSchema>;

export const rolesPageSchema = z.object({
  roles: z.array(roleSchema),
  /** Owners of the whole organisation only. */
  canEdit: z.boolean(),
  /** Locations whose Relay is too old to check "Take payments", or to drop access before the next sign-in. */
  oldRelays: z.array(z.string()),
});
export type RolesPage = z.infer<typeof rolesPageSchema>;

/** The first Relay that checks `payments:take` and reads a person's access again on every request. */
export const ROLES_RELAY_VERSION = '0.1.7';
