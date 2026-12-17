import { describe, expect, it } from 'vitest';
import { TerminalDb } from './local-db';

describe('TerminalDb', () => {
  it('queues outbox items in IndexedDB', async () => {
    const db = new TerminalDb(`test-${Math.random()}`);
    expect(await db.pendingCount()).toBe(0);
    const item = await db.enqueue('order.created', { table: 4 });
    expect(item.status).toBe('pending');
    expect(await db.pendingCount()).toBe(1);
    expect((await db.outbox.get(item.id))?.payload).toEqual({ table: 4 });
    db.close();
  });
});
