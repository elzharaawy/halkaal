import { schema } from '@tably/db/pg';
import {
  creditNoteNo,
  INVOICE_SETTINGS,
  invoiceNo,
  quotationNo,
  type InvoiceSetting,
  type InvoiceSettings,
  type InvoiceSettingsInput,
  type NamedAccount,
} from '@tably/domain';
import { INVOICE_ACCOUNT_CODE } from '@tably/ledger';
import { and, asc, desc, eq, ne } from 'drizzle-orm';
import type { AccessClaims } from '../auth/claims';
import { conflict } from '../authz';
import type { Tx } from '../db';
import { AppError } from '../errors';
import { nameOf } from '../finance/bank';

const { accounts, invoiceSettings, invoiceSettingsChanges } = schema;
export type SettingsDb = typeof invoiceSettings.$inferSelect;

/** Discounts given at the till (4900): never what an invoice sells. */
const DISCOUNT_ACCOUNT = '4900';

/** What an invoice line may sell to: like the menu's categories. */
export const salesAccounts = (tx: Tx, businessId: string): Promise<NamedAccount[]> =>
  tx
    .select({ id: accounts.id, code: accounts.code, name: accounts.name })
    .from(accounts)
    .where(
      and(
        eq(accounts.businessId, businessId),
        eq(accounts.type, 'revenue'),
        eq(accounts.isActive, true),
        ne(accounts.code, DISCOUNT_ACCOUNT),
      ),
    )
    .orderBy(asc(accounts.code));

const read = async (tx: Tx, businessId: string, lock = false) => {
  const query = tx.select().from(invoiceSettings).where(eq(invoiceSettings.businessId, businessId));
  const [row] = await (lock ? query.for('update') : query);
  return row;
};

/** What a business starts with: number 1, and the chart's own account for invoices. */
const defaultAccount = async (tx: Tx, businessId: string) =>
  (await salesAccounts(tx, businessId)).find((a) => a.code === INVOICE_ACCOUNT_CODE)?.id ?? null;

export async function settingsOf(
  tx: Tx,
  businessId: string,
): Promise<Omit<SettingsDb, 'orgId' | 'updatedAt'>> {
  return (
    (await read(tx, businessId)) ?? {
      businessId,
      howToPay: null,
      dueDays: null,
      accountId: await defaultAccount(tx, businessId),
      firstNumber: 1,
      lastInvoiceNo: null,
      lastCreditNo: null,
      lastQuotationNo: null,
    }
  );
}

/** The settings, held until the end: whoever takes a number holds them last, so nobody waits long. */
export async function holdSettings(tx: Tx, orgId: string, businessId: string): Promise<SettingsDb> {
  const row = await read(tx, businessId, true);
  if (row) return row;
  await tx
    .insert(invoiceSettings)
    .values({ businessId, orgId, accountId: await defaultAccount(tx, businessId) })
    .onConflictDoNothing();
  return (await read(tx, businessId, true))!;
}

export const nextInvoiceNo = (s: Pick<SettingsDb, 'lastInvoiceNo' | 'firstNumber'>): number =>
  s.lastInvoiceNo === null ? s.firstNumber : s.lastInvoiceNo + 1;

/** The next number of a business's invoices, credit notes or quotations; the caller must use it in the same transaction. */
export async function takeNumber(
  tx: Tx,
  orgId: string,
  businessId: string,
  of: 'invoice' | 'credit' | 'quotation',
): Promise<number> {
  const s = await holdSettings(tx, orgId, businessId);
  const n =
    of === 'invoice'
      ? nextInvoiceNo(s)
      : ((of === 'credit' ? s.lastCreditNo : s.lastQuotationNo) ?? 0) + 1;
  await tx
    .update(invoiceSettings)
    .set(
      of === 'invoice'
        ? { lastInvoiceNo: n }
        : of === 'credit'
          ? { lastCreditNo: n }
          : { lastQuotationNo: n },
    )
    .where(eq(invoiceSettings.businessId, businessId));
  return n;
}

export async function loadSettings(tx: Tx, businessId: string): Promise<InvoiceSettings> {
  const s = await settingsOf(tx, businessId);
  const changes = await tx
    .select()
    .from(invoiceSettingsChanges)
    .where(eq(invoiceSettingsChanges.businessId, businessId))
    .orderBy(desc(invoiceSettingsChanges.createdAt))
    .limit(100);
  const order = (what: string) => INVOICE_SETTINGS.indexOf(what as InvoiceSetting);
  return {
    businessId,
    howToPay: s.howToPay,
    dueDays: s.dueDays,
    accountId: s.accountId,
    accounts: await salesAccounts(tx, businessId),
    firstNumber: s.firstNumber,
    firstNumberFixed: s.lastInvoiceNo !== null,
    nextNumber: nextInvoiceNo(s),
    lastInvoice: s.lastInvoiceNo === null ? null : invoiceNo(s.lastInvoiceNo),
    lastCreditNote: s.lastCreditNo === null ? null : creditNoteNo(s.lastCreditNo),
    lastQuotation: s.lastQuotationNo === null ? null : quotationNo(s.lastQuotationNo),
    changes: changes
      .sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || order(a.what) - order(b.what),
      )
      .map((c) => ({
        what: c.what as InvoiceSetting,
        before: c.before,
        after: c.after,
        byName: c.byName,
        at: c.createdAt.toISOString(),
      })),
  };
}

/** Saves the settings, and who changed what: new bank details are a common fraud. */
export async function saveSettings(
  tx: Tx,
  c: AccessClaims,
  businessId: string,
  b: InvoiceSettingsInput,
): Promise<void> {
  const now = await holdSettings(tx, c.org, businessId);
  const all = await tx
    .select({ id: accounts.id, code: accounts.code, name: accounts.name })
    .from(accounts)
    .where(eq(accounts.businessId, businessId));
  if (
    b.accountId !== null &&
    b.accountId !== now.accountId &&
    !(await salesAccounts(tx, businessId)).some((a) => a.id === b.accountId)
  )
    throw new AppError(400, 'NOT_A_SALES_ACCOUNT', 'Choose an account of sales for the lines');
  if (now.lastInvoiceNo !== null && b.firstNumber !== now.firstNumber)
    throw conflict(
      `${invoiceNo(now.lastInvoiceNo)} is issued: the numbers go on from there`,
      'FIRST_NUMBER_FIXED',
    );
  const named = (id: string | null) => {
    const a = all.find((x) => x.id === id);
    return a ? `${a.code} ${a.name}` : null;
  };
  const text = (v: number | null) => (v === null ? null : String(v));
  const changes = (
    [
      ['how_to_pay', now.howToPay, b.howToPay],
      ['due_days', text(now.dueDays), text(b.dueDays)],
      ['account', named(now.accountId), named(b.accountId)],
      ['first_number', text(now.firstNumber), text(b.firstNumber)],
    ] as const
  ).filter(([, before, after]) => before !== after);
  if (changes.length === 0) return;
  await tx.update(invoiceSettings).set(b).where(eq(invoiceSettings.businessId, businessId));
  const byName = await nameOf(tx, c.sub);
  await tx.insert(invoiceSettingsChanges).values(
    changes.map(([what, before, after]) => ({
      orgId: c.org,
      businessId,
      what,
      before,
      after,
      byUserId: c.sub,
      byName,
    })),
  );
}
