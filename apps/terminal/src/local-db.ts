import { newId, type OutboxStatus } from '@tably/domain';
import Dexie, { type EntityTable } from 'dexie';

/** A change made on this terminal, waiting to be sent to the Relay (and from there to the cloud). */
export interface OutboxItem {
  id: string;
  kind: string;
  payload: unknown;
  status: OutboxStatus;
  attempts: number;
  createdAt: number;
}

export interface MetaItem {
  key: string;
  value: string;
}

/**
 * Terminal-local storage (IndexedDB via Dexie). Keeps the POS working when the Relay or the
 * internet is unavailable. Phase 0: an empty outbox and a meta store.
 */
export class TerminalDb extends Dexie {
  outbox!: EntityTable<OutboxItem, 'id'>;
  meta!: EntityTable<MetaItem, 'key'>;

  constructor(name = 'tably-terminal') {
    super(name);
    this.version(1).stores({
      outbox: 'id, status, createdAt',
      meta: 'key',
    });
  }

  async enqueue(kind: string, payload: unknown): Promise<OutboxItem> {
    const item: OutboxItem = {
      id: newId(),
      kind,
      payload,
      status: 'pending',
      attempts: 0,
      createdAt: Date.now(),
    };
    await this.outbox.add(item);
    return item;
  }

  pendingCount(): Promise<number> {
    return this.outbox.where('status').equals('pending').count();
  }
}

export const localDb = new TerminalDb();
