import { schema } from '@tably/db/pg';
import {
  OPENING_EQUITY_CODE,
  post,
  reversalOf,
  type Account,
  type JournalEntryDraft,
  type PostedJournalEntry,
} from '@tably/ledger';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { conflict } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { forbidden, notFound } from '../errors';
import { openDayFor } from './periods';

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
      isSystem: r.isSystem,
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

  /**
   * 3900 Opening Balance Equity. A business may have made an account 3900 of its own before Tably had one: any other
   * type than equity would put opening stock in the wrong place, so nothing posts then.
   */
  async openingEquity(tx: Tx, businessId: string): Promise<string> {
    const [row] = await tx
      .select({ id: accounts.id, type: accounts.type })
      .from(accounts)
      .where(and(eq(accounts.businessId, businessId), eq(accounts.code, OPENING_EQUITY_CODE)));
    if (row?.type !== 'equity')
      throw conflict(
        `Opening stock needs account ${OPENING_EQUITY_CODE} to be an equity account`,
        'LEDGER_NOT_READY',
      );
    return row.id;
  }

  /** Validate and write an entry inside the caller's tenant. */
  async postEntry(orgId: string, draft: JournalEntryDraft): Promise<PostedJournalEntry> {
    if (draft.orgId !== orgId) throw forbidden('Entry belongs to another organisation');
    return withTenant(this.db, orgId, (tx) => this.postInTx(tx, draft));
  }

  /**
   * For callers already inside withTenant (e.g. a sale that posts its entry atomically). A day in a locked month moves
   * to the first open one for what the POS and the Relay post, and is refused for anything a person dated (`periods.ts`),
   * unless the caller says it may come late.
   */
  async postInTx(
    tx: Tx,
    asked: JournalEntryDraft,
    opts: { late?: boolean } = {},
  ): Promise<PostedJournalEntry> {
    const { draft, lateOf } = await openDayFor(tx, asked, opts.late);
    const entry = post(draft, await this.loadChart(tx, draft.businessId));
    await tx.insert(journalEntries).values({
      id: entry.id,
      orgId: entry.orgId,
      businessId: entry.businessId,
      locationId: entry.locationId,
      entryDate: entry.entryDate,
      lateOf,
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

  /** A posted entry with its lines, as the ledger package reads it. */
  async loadEntry(tx: Tx, id: string): Promise<PostedJournalEntry> {
    const [e] = await tx.select().from(journalEntries).where(eq(journalEntries.id, id));
    if (!e) throw notFound('Journal entry not found');
    const lines = await tx
      .select()
      .from(journalLines)
      .where(eq(journalLines.entryId, id))
      .orderBy(asc(journalLines.lineNo));
    return {
      id: e.id,
      orgId: e.orgId,
      businessId: e.businessId,
      locationId: e.locationId,
      entryDate: e.entryDate,
      description: e.description,
      currency: e.currency as PostedJournalEntry['currency'],
      sourceType: e.sourceType,
      sourceId: e.sourceId,
      reversesEntryId: e.reversesEntryId,
      postedAt: e.postedAt.toISOString(),
      totalMinor: lines.reduce((s, l) => s + l.debitMinor, 0),
      lines: lines.map((l) => ({
        id: l.id,
        lineNo: l.lineNo,
        accountId: l.accountId,
        debitMinor: l.debitMinor,
        creditMinor: l.creditMinor,
        memo: l.memo,
      })),
    };
  }

  /** The entry a record posted. */
  async entryOfSource(
    tx: Tx,
    businessId: string,
    source: { type: string; id: string },
  ): Promise<PostedJournalEntry> {
    const [row] = await tx
      .select({ id: journalEntries.id })
      .from(journalEntries)
      .where(
        and(
          eq(journalEntries.businessId, businessId),
          eq(journalEntries.sourceType, source.type),
          eq(journalEntries.sourceId, source.id),
          isNull(journalEntries.reversesEntryId),
        ),
      );
    if (!row) throw notFound('Journal entry not found');
    return this.loadEntry(tx, row.id);
  }

  /** Posts the opposite of the entry a record posted, so undoing the record takes it out of the books. */
  async reverseSource(
    tx: Tx,
    businessId: string,
    source: { type: string; id: string },
    entryDate: string,
    description: string,
  ): Promise<PostedJournalEntry> {
    const entry = await this.entryOfSource(tx, businessId, source);
    return this.postInTx(tx, reversalOf(entry, entryDate, description));
  }
}

/**
 * Run the deferred journal balance checks now (inside a savepoint), and put them back to deferred. Named rather
 * than `all`: entry numbering (`journal_entries_number`) must stay at commit, so its counter lock is taken last.
 */
export const BALANCE_CHECKS_NOW = sql`set constraints journal_entries_balanced, journal_lines_balanced immediate`;
export const BALANCE_CHECKS_DEFERRED = sql`set constraints journal_entries_balanced, journal_lines_balanced deferred`;
