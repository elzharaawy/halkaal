import { schema } from '@tably/db/pg';
import type { AccountMovement, StatementAccount } from '@tably/ledger';
import { eq, gte, lte, sql } from 'drizzle-orm';
import { and2 } from '../authz';
import type { Tx } from '../db';

const { accounts, journalEntries, journalLines } = schema;

/* What the statements and the month end read from the journal. */

export interface Span {
  from: string | null;
  to: string;
  /** undefined = every entry; null = entries of the whole business only (no location). */
  locationId?: string | null;
}

/** Each account's debits and credits over a span of the journal. */
export async function movements(
  tx: Tx,
  businessId: string,
  span: Span,
): Promise<AccountMovement[]> {
  const rows = await tx
    .select({
      accountId: journalLines.accountId,
      debit: sql<string>`coalesce(sum(${journalLines.debitMinor}), 0)`,
      credit: sql<string>`coalesce(sum(${journalLines.creditMinor}), 0)`,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(
      and2(
        eq(journalEntries.businessId, businessId),
        span.from ? gte(journalEntries.entryDate, span.from) : undefined,
        lte(journalEntries.entryDate, span.to),
        span.locationId === undefined
          ? undefined
          : span.locationId === null
            ? sql`${journalEntries.locationId} is null`
            : eq(journalEntries.locationId, span.locationId),
      ),
    )
    .groupBy(journalLines.accountId);
  return rows.map((r) => ({
    accountId: r.accountId,
    debitMinor: Number(r.debit),
    creditMinor: Number(r.credit),
  }));
}

/** The business's chart as the statement maths reads it. */
export async function statementAccounts(tx: Tx, businessId: string): Promise<StatementAccount[]> {
  const chart = await tx.select().from(accounts).where(eq(accounts.businessId, businessId));
  return chart.map((a) => ({
    id: a.id,
    businessId: a.businessId,
    code: a.code,
    name: a.name,
    type: a.type,
    currency: a.currency as StatementAccount['currency'],
    isActive: a.isActive,
    reportGroup: a.reportGroup,
  }));
}
