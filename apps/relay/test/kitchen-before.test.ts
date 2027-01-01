import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const folder = fileURLToPath(new URL('../../../packages/db/migrations/sqlite/', import.meta.url));
const run = (db: DatabaseSync, file: string) => {
  for (const s of readFileSync(path.join(folder, file), 'utf8').split('--> statement-breakpoint'))
    db.exec(s);
};

describe('a Relay updated in the middle of a day (0016_kitchen_states)', () => {
  it('counts items of tickets bumped before as served, and changes nothing else of an order', () => {
    const db = new DatabaseSync(':memory:');
    const files = readdirSync(folder)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    for (const f of files.filter((x) => x < '0016')) run(db, f);
    const line = (id: string, ticketId: string | null, status = 'sent') => ({
      id,
      ticketId,
      status,
      name: 'Burger "Özil"',
      unitPriceMinor: 1_250,
      modifiers: [{ name: 'Well done', priceMinor: 0 }],
      note: null,
      rate: 0.5,
      open: true,
    });
    const order = {
      id: 'o1',
      covers: 2,
      note: null,
      lines: [line('b', 'done'), line('a', 'new'), line('v', 'done', 'void'), line('p', null)],
    };
    const paid = { id: 'o2', lines: [line('z', 'done2')] };
    const insert = (table: string, row: Record<string, string | number | null>) => {
      // The columns this test does not care about get something of their type.
      const cols = db.prepare(`pragma table_info(${table})`).all() as {
        name: string;
        type: string;
        notnull: number;
        dflt_value: unknown;
      }[];
      const full = Object.fromEntries(
        cols
          .filter((c) => c.name in row || (c.notnull && c.dflt_value === null))
          .map((c) => [c.name, row[c.name] ?? (/int/i.test(c.type) ? 0 : 'x')]),
      );
      const names = Object.keys(full);
      db.prepare(
        `insert into ${table} (${names.join(',')}) values (${names.map(() => '?').join(',')})`,
      ).run(...(Object.values(full) as (string | number)[]));
    };
    insert('live_orders', {
      id: 'o1',
      status: 'open',
      trading_day: 'd1',
      order_number: 1,
      data: JSON.stringify(order),
    });
    insert('live_orders', {
      id: 'o2',
      status: 'paid',
      trading_day: 'd1',
      order_number: 2,
      data: JSON.stringify(paid),
    });
    const at = Date.UTC(2026, 11, 31, 18, 5, 6, 789);
    insert('live_tickets', { id: 'done', order_id: 'o1', status: 'done', done_at: at });
    insert('live_tickets', { id: 'new', order_id: 'o1', status: 'new' });
    insert('live_tickets', { id: 'done2', order_id: 'o2', status: 'done', done_at: at });
    for (const f of files.filter((x) => x >= '0016')) run(db, f);

    const saved = (id: string) =>
      JSON.parse(
        (db.prepare('select data from live_orders where id = ?').get(id) as { data: string }).data,
      ) as typeof order;
    const iso = new Date(at).toISOString();
    expect(saved('o1')).toEqual({
      ...order,
      lines: order.lines.map((l) =>
        l.id === 'b'
          ? {
              ...l,
              kitchen: {
                preparingAt: null,
                readyAt: iso,
                servedAt: iso,
                servedByName: null,
                ask: null,
              },
            }
          : l,
      ),
    });
    expect(saved('o2')).toEqual(paid);
    // 0018: what was finished before counts as bumped, so the kitchen screen does not show it again.
    const bumped = db.prepare('select id, done_at, bumped_at from live_tickets order by id').all();
    expect(bumped.map((t) => ({ ...t }))).toEqual([
      { id: 'done', done_at: at, bumped_at: at },
      { id: 'done2', done_at: at, bumped_at: at },
      { id: 'new', done_at: null, bumped_at: null },
    ]);
    db.close();
  });
});
