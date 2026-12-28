import { formatMinor, type NamedAccount } from '@tably/domain';
import { schema } from '@tably/db/pg';
import { and, eq, sql, type SQL } from 'drizzle-orm';
import type { Tx } from '../db';
import type { StockDiscrepancy } from '../stock/levels';

/** An account of the business by its starter-chart code, under the name the business gave it. */
export async function namedAccount(
  tx: Tx,
  businessId: string,
  code: string,
): Promise<NamedAccount | null> {
  const { accounts } = schema;
  const [row] = await tx
    .select({ id: accounts.id, code: accounts.code, name: accounts.name })
    .from(accounts)
    .where(and(eq(accounts.businessId, businessId), eq(accounts.code, code)));
  return row ?? null;
}

/** The day a credit note `c` is in the books: it keeps none of its own. */
export const CREDIT_NOTE_DAY = sql`(select e.entry_date from journal_entries e
  where e.business_id = c.business_id and e.source_type = 'supplier_credit' and e.source_id = c.id::text
    and e.reverses_entry_id is null)`;

/**
 * What is owed to suppliers, bill by bill, beside account 2300. The account is open to manual entries (an old debt, for
 * example), so what was typed there by hand is a figure of its own: bills + typed by hand = the account, to the cent.
 * One statement, so a bill entered meanwhile is in all three figures or in none.
 */
export async function suppliersAgainstBooks(
  tx: Tx,
  businessId: string,
  /** As the books stood at the end of this day; default: everything in them. */
  upTo?: string,
) {
  const by = (column: SQL) => (upTo ? sql`and ${column} <= ${upTo}::date` : sql``);
  const { rows } = await tx.execute<{ bills: string; typed: string; balance: string }>(sql`
    with b as (
      select id, total_minor from supplier_bills where business_id = ${businessId} ${by(sql`bill_date`)}
    ),
    l as (
      select jl.credit_minor - jl.debit_minor as minor,
        e.source_type = 'manual' or coalesce(o.source_type = 'manual', false) as by_hand
      from journal_lines jl
      join journal_entries e on e.id = jl.entry_id
      join accounts a on a.id = jl.account_id
      left join journal_entries o on o.id = e.reverses_entry_id
      where e.business_id = ${businessId} and a.code = '2300' ${by(sql`e.entry_date`)}
    )
    select
      (select coalesce(sum(total_minor), 0) from b)
        - (select coalesce(sum(p.amount_minor), 0) from supplier_payments p join b on b.id = p.bill_id
            where true ${by(sql`p.entry_date`)})
        - (select coalesce(sum(c.amount_minor), 0) from supplier_credits c join b on b.id = c.bill_id
            where true ${by(CREDIT_NOTE_DAY)}) as bills,
      (select coalesce(sum(minor) filter (where by_hand), 0) from l) as typed,
      (select coalesce(sum(minor), 0) from l) as balance`);
  const billsMinor = Number(rows[0]!.bills);
  const typedMinor = Number(rows[0]!.typed);
  const balanceMinor = Number(rows[0]!.balance);
  return {
    billsMinor,
    typedMinor,
    balanceMinor,
    matches: billsMinor + typedMinor === balanceMinor,
  };
}

/** The hourly check of the same. */
export async function reconcileSuppliers(tx: Tx, businessId: string): Promise<StockDiscrepancy[]> {
  const s = await suppliersAgainstBooks(tx, businessId);
  return s.matches
    ? []
    : [
        {
          what: 'supplier_debt_vs_ledger',
          detail: `Suppliers: ${formatMinor(s.billsMinor)} owed on bills and ${formatMinor(s.typedMinor)} typed by hand, ${formatMinor(s.balanceMinor)} on account 2300`,
        },
      ];
}
