import { schema } from '@tably/db/pg';
import { LedgerError, reversalOf, type JournalEntryDraft } from '@tably/ledger';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, withTenant, type Db } from '../src/db';
import { LedgerService } from '../src/ledger/ledger-service';
import { expectPgError, ORG_A, ORG_B, resetDatabase } from './helpers';

let db: Db;
let close: () => Promise<void>;
let ledger: LedgerService;
let acct: Record<string, string>;

beforeAll(() => {
  const c = createDb(process.env.DATABASE_URL!);
  db = c.db;
  close = () => c.pool.end();
  ledger = new LedgerService(db);
});
afterAll(() => close());
beforeEach(async () => {
  await resetDatabase();
  const rows = await withTenant(db, ORG_A.ids.org, (tx) => tx.select().from(schema.accounts));
  acct = Object.fromEntries(rows.map((r) => [r.code, r.id]));
});

const cardSale = (): JournalEntryDraft => ({
  orgId: ORG_A.ids.org,
  businessId: ORG_A.ids.business,
  locationId: ORG_A.ids.location,
  entryDate: '2026-12-18',
  description: 'Card sale, table 4',
  currency: 'USD',
  sourceType: 'test',
  sourceId: 'sale-1',
  lines: [
    { accountId: acct['1010']!, debitMinor: 3600 },
    { accountId: acct['4000']!, creditMinor: 3000 },
    { accountId: acct['2100']!, creditMinor: 600 },
  ],
});

describe('LedgerService', () => {
  it('posts a balanced entry and stores it', async () => {
    const entry = await ledger.postEntry(ORG_A.ids.org, cardSale());
    const lines = await withTenant(db, ORG_A.ids.org, (tx) =>
      tx.select().from(schema.journalLines).where(eq(schema.journalLines.entryId, entry.id)),
    );
    expect(lines).toHaveLength(3);
    expect(lines.reduce((s, l) => s + l.debitMinor, 0)).toBe(3600);
    expect(lines.reduce((s, l) => s + l.creditMinor, 0)).toBe(3600);
  });

  it('rejects an unbalanced entry before touching the database', async () => {
    const draft = cardSale();
    const unbalanced = {
      ...draft,
      lines: [...draft.lines.slice(0, 2), { accountId: acct['2100']!, creditMinor: 599 }],
    };
    await expect(ledger.postEntry(ORG_A.ids.org, unbalanced)).rejects.toBeInstanceOf(LedgerError);
    const count = await withTenant(db, ORG_A.ids.org, (tx) =>
      tx.select().from(schema.journalEntries),
    );
    expect(count).toEqual([]);
  });

  it('refuses entries for another organisation', async () => {
    await expect(ledger.postEntry(ORG_B.ids.org, cardSale())).rejects.toThrow(
      /another organisation/,
    );
  });

  it('is idempotent per source document', async () => {
    await ledger.postEntry(ORG_A.ids.org, cardSale());
    await expect(ledger.postEntry(ORG_A.ids.org, cardSale())).rejects.toThrow();
  });

  it('can post a reversal', async () => {
    const entry = await ledger.postEntry(ORG_A.ids.org, cardSale());
    const reversal = await ledger.postEntry(ORG_A.ids.org, reversalOf(entry, '2026-12-19'));
    expect(reversal.reversesEntryId).toBe(entry.id);
  });
});

describe('database ledger guarantees', () => {
  const insertEntry = (tx: Parameters<Parameters<typeof withTenant>[2]>[0], description: string) =>
    tx
      .insert(schema.journalEntries)
      .values({
        orgId: ORG_A.ids.org,
        businessId: ORG_A.ids.business,
        entryDate: '2026-12-18',
        description,
      })
      .returning();

  it('rejects an unbalanced entry written directly with SQL (deferred trigger)', async () => {
    await expectPgError(
      withTenant(db, ORG_A.ids.org, async (tx) => {
        const [e] = await insertEntry(tx, 'bad');
        await tx.insert(schema.journalLines).values([
          {
            orgId: ORG_A.ids.org,
            entryId: e!.id,
            lineNo: 1,
            accountId: acct['1000']!,
            debitMinor: 100,
          },
          {
            orgId: ORG_A.ids.org,
            entryId: e!.id,
            lineNo: 2,
            accountId: acct['4000']!,
            creditMinor: 90,
          },
        ]);
      }),
      /unbalanced/,
    );
  });

  it('rejects an entry with no lines', async () => {
    await expectPgError(
      withTenant(db, ORG_A.ids.org, async (tx) => {
        await insertEntry(tx, 'empty');
      }),
      /fewer than two lines/,
    );
  });

  it('rejects a line with both a debit and a credit', async () => {
    await expectPgError(
      withTenant(db, ORG_A.ids.org, async (tx) => {
        const [e] = await insertEntry(tx, 'x');
        await tx.insert(schema.journalLines).values([
          {
            orgId: ORG_A.ids.org,
            entryId: e!.id,
            lineNo: 1,
            accountId: acct['1000']!,
            debitMinor: 100,
            creditMinor: 100,
          },
        ]);
      }),
      /journal_lines_one_side/,
    );
  });

  it('does not allow posted entries to be changed or deleted', async () => {
    const entry = await ledger.postEntry(ORG_A.ids.org, cardSale());
    await expectPgError(
      withTenant(db, ORG_A.ids.org, (tx) =>
        tx
          .update(schema.journalLines)
          .set({ debitMinor: 1 })
          .where(eq(schema.journalLines.entryId, entry.id)),
      ),
      /permission denied/,
    );
    await expectPgError(
      withTenant(db, ORG_A.ids.org, (tx) =>
        tx.execute(sql`delete from journal_entries where id = ${entry.id}`),
      ),
      /permission denied/,
    );
  });
});

describe('account guards (phase 5 slice 4)', () => {
  const update = (code: string, set: Partial<typeof schema.accounts.$inferInsert>) =>
    withTenant(db, ORG_A.ids.org, (tx) =>
      tx.update(schema.accounts).set(set).where(eq(schema.accounts.id, acct[code]!)),
    );

  it('keeps codes and types, and system accounts as they are', async () => {
    await expectPgError(update('4000', { code: '4999' }), /cannot change its code/);
    await expectPgError(update('6300', { type: 'asset' }), /cannot change its code/);
    await expectPgError(update('2200', { name: 'Gratuities' }), /system account/);
    await expectPgError(update('1200', { isActive: false }), /system account/);
    await expectPgError(update('1010', { isSystem: false }), /system account/);
    await update('4000', { name: 'Kitchen sales', reportGroup: 'Sales' });
  });

  it('never deletes an account', async () => {
    await expectPgError(
      withTenant(db, ORG_A.ids.org, (tx) =>
        tx.delete(schema.accounts).where(eq(schema.accounts.id, acct['6300']!)),
      ),
      /permission denied/,
    );
  });
});
