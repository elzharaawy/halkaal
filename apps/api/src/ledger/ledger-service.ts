import { schema } from '@tably/db/pg';
import { post, type Account, type JournalEntryDraft, type PostedJournalEntry } from '@tably/ledger';
import { eq, sql } from 'drizzle-orm';
import { conflict } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { forbidden } from '../errors';

const { accounts, journalEntries, journalLines } = schema;

/**
 * Persists journal entries. Validation is done by @tably/ledger's post(); the database also
 * enforces balance (deferred constraint trigger) and immutability (no UPDATE/DELETE).
 */
export class LedgerService {
  constructor(private readonly db: Db) {}

  async loadChart(tx: Tx, businessId: string): Promise<Account[]> {
    const rows = await tx.select().from(accounts).where(eq(accounts.businessId, businessId));
    return rows.map((r) => ({
      id: r.id,
      businessId: r.businessId,
      code: r.code,
      name: r.name,
      type: r.type,
      currency: r.currency as Account['currency'],
      isActive: r.isActive,
    }));
  }

  /** The business's account ids by code; a missing one means the chart is not set up (409). */
  async accountsByCode(tx: Tx, businessId: string): Promise<(code: string) => string> {
    const chart = await tx
      .select({ id: accounts.id, code: accounts.code })
      .from(accounts)
      .where(eq(accounts.businessId, businessId));
    const byCode = new Map(chart.map((a) => [a.code, a.id]));
    return (code: string) => {
      const id = byCode.get(code);
      if (!id) throw conflict(`The chart of accounts has no account ${code}`, 'LEDGER_NOT_READY');
      return id;
    };
  }

  /** Validate and write an entry inside the caller's tenant. */
  async postEntry(orgId: string, draft: JournalEntryDraft): Promise<PostedJournalEntry> {
    if (draft.orgId !== orgId) throw forbidden('Entry belongs to another organisation');
    return withTenant(this.db, orgId, (tx) => this.postInTx(tx, draft));
  }

  /** For callers already inside withTenant (e.g. a sale that posts its entry atomically). */
  async postInTx(tx: Tx, draft: JournalEntryDraft): Promise<PostedJournalEntry> {
    const entry = post(draft, await this.loadChart(tx, draft.businessId));
    await tx.insert(journalEntries).values({
      id: entry.id,
      orgId: entry.orgId,
      businessId: entry.businessId,
      locationId: entry.locationId,
      entryDate: entry.entryDate,
      description: entry.description,
      currency: entry.currency,
      sourceType: entry.sourceType,
      sourceId: entry.sourceId,
      reversesEntryId: entry.reversesEntryId,
      postedAt: new Date(entry.postedAt),
    });
    await tx.insert(journalLines).values(
      entry.lines.map((l) => ({
        id: l.id,
        orgId: entry.orgId,
        entryId: entry.id,
        lineNo: l.lineNo,
        accountId: l.accountId,
        debitMinor: l.debitMinor,
        creditMinor: l.creditMinor,
        memo: l.memo,
      })),
    );
    return entry;
  }
}

/**
 * Run the deferred journal balance checks now (inside a savepoint), and put them back to deferred. Named rather
 * than `all`: entry numbering (`journal_entries_number`) must stay at commit, so its counter lock is taken last.
 */
export const BALANCE_CHECKS_NOW = sql`set constraints journal_entries_balanced, journal_lines_balanced immediate`;
export const BALANCE_CHECKS_DEFERRED = sql`set constraints journal_entries_balanced, journal_lines_balanced deferred`;
