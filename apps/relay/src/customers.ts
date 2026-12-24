import { schema } from '@tably/db/sqlite';
import {
  creditHold,
  matchesCustomer,
  POS_CUSTOMERS_SHOWN,
  RELAY_OFFLINE_AFTER_MS,
  tradingDay,
  type PosCredit,
  type PosCustomer,
  type RelayCustomer,
  type RelayCustomers,
} from '@tably/domain';
import { type PaymentRecord } from '@tably/pos-core';
import { and, eq, gt, inArray } from 'drizzle-orm';
import { RelayError } from './auth';
import type { RelayDb } from './db';

type Held = NonNullable<RelayCustomers['data']> & {
  version: string;
  lastSeq: number;
  checkedAt: Date;
};

const { hqCustomers, outbox } = schema;

/**
 * The customers of the business and what they owe, as the cloud last said (asked with every cloud check). An account
 * works at every location, so once the cloud is out of reach its balance may be old: `mayBeOld` then asks for a manager.
 */
export class CustomerBook {
  private held: Held | null = null;
  private byId = new Map<string, RelayCustomer>();

  constructor(
    private readonly db: RelayDb,
    private readonly alone: <T>(fn: () => Promise<T>) => Promise<T>,
  ) {}

  async load(): Promise<void> {
    const [row] = await this.db.select().from(hqCustomers).where(eq(hqCustomers.id, 1));
    this.hold(
      row
        ? {
            ...(row.data as NonNullable<RelayCustomers['data']>),
            version: row.version,
            lastSeq: row.lastSeq,
            checkedAt: row.checkedAt,
          }
        : null,
    );
  }

  private hold(held: Held | null) {
    this.held = held;
    this.byId = new Map(held?.customers.map((c) => [c.id, c]));
  }

  get version(): string | null {
    return this.held?.version ?? null;
  }

  /** The name to show on a bill; null once their details were deleted in HQ. */
  readonly nameOf = (id: string): string | null => this.byId.get(id)?.name ?? null;

  /** The cloud's answer: a new copy, or that the one held is still right. */
  async take(answer: RelayCustomers): Promise<void> {
    const data =
      answer.data ??
      (this.held?.version === answer.version
        ? { holdDays: this.held.holdDays, customers: this.held.customers }
        : null);
    if (!data) return;
    const row = {
      version: answer.version,
      lastSeq: answer.lastSeq,
      data,
      checkedAt: new Date(),
    };
    await this.alone(() =>
      this.db
        .insert(hqCustomers)
        .values({ id: 1, ...row })
        .onConflictDoUpdate({ target: hqCustomers.id, set: row }),
    );
    this.hold({ ...data, version: row.version, lastSeq: row.lastSeq, checkedAt: row.checkedAt });
  }

  async clear(): Promise<void> {
    await this.alone(() => this.db.delete(hqCustomers));
    this.hold(null);
  }

  /** What this Relay put on accounts (or gave back to them) that the balances held do not count yet. */
  private async since(db: RelayDb): Promise<Map<string, number>> {
    const rows = await db
      .select({ payload: outbox.payload })
      .from(outbox)
      .where(
        and(
          inArray(outbox.kind, ['payment.captured', 'refund.issued']),
          gt(outbox.seq, this.held?.lastSeq ?? 0),
        ),
      );
    const own = new Map<string, number>();
    for (const r of rows) {
      const e = r.payload as { payment?: PaymentRecord; refund?: PaymentRecord };
      const p = e.payment ?? e.refund;
      if (p?.method !== 'account' || !p.customerId) continue;
      const n = (p.amountMinor + p.tipMinor) * (e.refund ? -1 : 1);
      own.set(p.customerId, (own.get(p.customerId) ?? 0) + n);
    }
    return own;
  }

  private creditOf(
    c: RelayCustomer,
    own: ReadonlyMap<string, number>,
    today: string,
  ): PosCredit | null {
    if (!c.credit || !this.held) return null;
    const { heldByHand, oldestDueOn, limitMinor, owedMinor } = c.credit;
    return {
      owedMinor: owedMinor + (own.get(c.id) ?? 0),
      limitMinor,
      hold: creditHold({ heldByHand, oldestDueOn, holdDays: this.held.holdDays, today }),
      mayBeOld: Date.now() - this.held.checkedAt.getTime() > RELAY_OFFLINE_AFTER_MS,
    };
  }

  /** Customers a search finds, for the till. */
  async find(
    db: RelayDb,
    query: { q: string; credit: 'true' | 'false' },
    place: { timezone: string; dayRolloverHour: number },
  ): Promise<PosCustomer[]> {
    const own = await this.since(db);
    const today = tradingDay(new Date(), place.timezone, place.dayRolloverHour);
    return (this.held?.customers ?? [])
      .filter((c) => (query.credit === 'false' || c.credit) && matchesCustomer(c, query.q))
      .slice(0, POS_CUSTOMERS_SHOWN)
      .map((c) => ({
        id: c.id,
        name: c.name,
        isCompany: c.isCompany,
        phoneEnd: c.phoneEnd,
        credit: this.creditOf(c, own, today),
      }));
  }

  /** One customer's account as it stands now; 404 for somebody this Relay does not know. */
  async credit(
    db: RelayDb,
    id: string,
    place: { timezone: string; dayRolloverHour: number },
  ): Promise<PosCredit | null> {
    const c = this.known(id);
    return this.creditOf(
      c,
      await this.since(db),
      tradingDay(new Date(), place.timezone, place.dayRolloverHour),
    );
  }

  known(id: string): RelayCustomer {
    const c = this.byId.get(id);
    if (!c) throw new RelayError(404, 'NOT_FOUND', 'Customer not found');
    return c;
  }
}
