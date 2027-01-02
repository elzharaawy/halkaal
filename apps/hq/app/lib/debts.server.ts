import type {
  CustomerLedger,
  CustomerStatement,
  StaffCreditReport,
  SupplierAging,
  SupplierPaymentsReport,
  TransferRegister,
  WriteOffRegister,
} from '@tably/domain';
import { apiOrThrow, type Ctx } from './api.server';
import { financeQuery } from './finance.server';

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The customer ledger (`/reports/customer-ledger`): every location, over the page's days. */
export async function loadCustomerLedger(request: Request, context: Ctx) {
  const { businessId, from, to, range } = await financeQuery(request, context);
  const report = await apiOrThrow<CustomerLedger>(
    context,
    `/businesses/${businessId}/customer-ledger?from=${from}&to=${to}`,
  );
  return { report, range };
}

/** The write-off register (`/reports/write-offs`): the whole business, over the page's days. */
export async function loadWriteOffs(request: Request, context: Ctx) {
  const { businessId, from, to, range } = await financeQuery(request, context);
  const report = await apiOrThrow<WriteOffRegister>(
    context,
    `/businesses/${businessId}/write-offs?from=${from}&to=${to}`,
  );
  return { report, range };
}

/** Debts moved to somebody else (`/reports/credit-transfers`): the whole business, over the page's days. */
export async function loadTransfers(request: Request, context: Ctx) {
  const { businessId, from, to, range } = await financeQuery(request, context);
  const report = await apiOrThrow<TransferRegister>(
    context,
    `/businesses/${businessId}/credit-transfers?from=${from}&to=${to}`,
  );
  return { report, range };
}

/** What each member of staff owed, over the page's days (`/reports/staff-credit`). */
export async function loadStaffCreditReport(request: Request, context: Ctx) {
  const { businessId, from, to, range } = await financeQuery(request, context);
  const report = await apiOrThrow<StaffCreditReport>(
    context,
    `/businesses/${businessId}/staff-credit-report?from=${from}&to=${to}`,
  );
  return { report, range };
}

/** One customer's statement (`/customers/:customerId/statement`). */
export async function loadStatement(request: Request, context: Ctx, customerId: string) {
  const { from, to, range } = await financeQuery(request, context);
  const report = await apiOrThrow<CustomerStatement>(
    context,
    `/customers/${encodeURIComponent(customerId)}/statement?from=${from}&to=${to}`,
  );
  return { report, range };
}

/** Supplier bills by age (`/reports/supplier-aging`), or what was paid (`?tab=payments`). */
export async function loadSupplierDebts(request: Request, context: Ctx) {
  const f = await financeQuery(request, context);
  const { businessId, from, to, range, locationId, choices, query } = f;
  const base = { range, locationId, choices };
  const api = new URLSearchParams(locationId === 'all' ? {} : { locationId });
  if (query.get('tab') === 'payments') {
    const supplier = query.get('supplier') || null;
    api.set('from', from);
    api.set('to', to);
    if (supplier) api.set('supplierId', supplier);
    const report = await apiOrThrow<SupplierPaymentsReport>(
      context,
      `/businesses/${businessId}/supplier-payments?${api}`,
    );
    return { tab: 'payments' as const, report, supplier, ...base };
  }
  const asOf = query.get('asOf');
  if (asOf && ISO_DAY.test(asOf)) api.set('asOf', asOf);
  const report = await apiOrThrow<SupplierAging>(
    context,
    `/businesses/${businessId}/supplier-aging?${api}`,
  );
  return { tab: 'age' as const, report, ...base };
}
