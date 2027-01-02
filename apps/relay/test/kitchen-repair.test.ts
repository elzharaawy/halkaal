import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repair = readFileSync(
  fileURLToPath(
    new URL('../../../packages/db/migrations/sqlite/0017_kitchen_states_list.sql', import.meta.url),
  ),
  'utf8',
);

describe('orders whose lines 0016 wrote as text (0017_kitchen_states_list)', () => {
  const lines = [
    {
      id: 'b',
      name: 'Burger "Özil" \\ 100%',
      note: 'no\nonion 🧅',
      rate: 0.5,
      open: true,
      kitchen: { readyAt: '2026-12-31T18:05:06.789Z', ask: null },
    },
    { id: 'a', name: '[1]', note: null, modifiers: [{ name: 'Well done', priceMinor: 0 }] },
  ];
  const order = { id: 'o', covers: 2, note: '[]', lines };

  it('makes them a list again, and leaves every other order exactly as it was', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('create table live_orders (id text primary key, status text, data text)');
    const put = db.prepare('insert into live_orders values (?, ?, ?)');
    // Spaces, a repeated key and a long number: written back, any of them would look different.
    const untouched = {
      list: JSON.stringify(order),
      empty: '{"id":"e","lines":[]}',
      odd: '{ "id" : "s", "n": 1.50, "n": 12345678901234567890,\n "lines" : [ { "id":"x" } ] }',
      none: '{"id":"n"}',
      paid: JSON.stringify({ ...order, id: 'p' }),
    };
    for (const [id, data] of Object.entries(untouched))
      put.run(id, id === 'paid' ? 'paid' : 'open', data);
    put.run('text', 'open', JSON.stringify({ ...order, lines: JSON.stringify(lines) }));
    const all = () =>
      Object.fromEntries(
        (
          db.prepare('select id, data from live_orders').all() as { id: string; data: string }[]
        ).map((r) => [r.id, r.data]),
      );

    db.exec(repair);
    const { text, ...rest } = all();
    expect(JSON.parse(text!)).toEqual(order);
    expect(rest).toEqual(untouched);

    // Once more: there is nothing left to do.
    const before = all();
    db.exec(repair);
    expect(all()).toEqual(before);
    db.close();
  });
});
