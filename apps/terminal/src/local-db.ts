import { newId, type Order, type OutboxStatus } from '@tably/domain';
import Dexie, { type EntityTable } from 'dexie';
import type { Draft } from './draft';

/** A change made on this terminal, waiting to be sent to the Relay (and from there to the cloud). */
export interface OutboxItem {
  id: string;
  kind: string;
  payload: unknown;
  status: OutboxStatus;
  attempts: number;
  createdAt: number;
  /** Why the Relay refused it (status failed). */
  error?: string;
}

/** An order as this tablet last saw it, or made it while the Relay was out of reach. */
export interface CachedOrder {
  id: string;
  order: Order;
}

/** A picture kept on the tablet (`photos.ts`). */
export interface KeptPhoto {
  id: string;
  kind: 'menu' | 'logo';
  type: string;
  data: ArrayBuffer;
}

/** Items made in the same millisecond still keep the order they were made in. */
let lastStamp = 0;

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
  orders!: EntityTable<CachedOrder, 'id'>;
  photos!: EntityTable<KeptPhoto, 'id'>;
  /** New orders that were not placed yet, one per person and location (`draft.ts`). */
  drafts!: EntityTable<Draft, 'key'>;

  constructor(name = 'tably-terminal') {
    super(name);
    this.version(1).stores({
      outbox: 'id, status, createdAt',
      meta: 'key',
    });
    this.version(2).stores({
      outbox: 'id, status, createdAt',
      meta: 'key',
      orders: 'id',
    });
    this.version(3).stores({ photos: 'id, kind' });
    this.version(4).stores({ drafts: 'key' });
  }

  /** `id` is the change's command id when it is one: the Relay answers a repeat of it with the first result. */
  async enqueue(kind: string, payload: unknown, id: string = newId()): Promise<OutboxItem> {
    lastStamp = Math.max(Date.now(), lastStamp + 1);
    const item: OutboxItem = {
      id,
      kind,
      payload,
      status: 'pending',
      attempts: 0,
      createdAt: lastStamp,
    };
    await this.outbox.add(item);
    return item;
  }

  pendingCount(): Promise<number> {
    return this.outbox.where('status').equals('pending').count();
  }
}

export const localDb = new TerminalDb();
