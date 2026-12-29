import { schema } from '@tably/db/sqlite';
import {
  creditHold,
  matchesCustomer,
  phoneEndOf,
  phoneKey,
  POS_CUSTOMERS_SHOWN,
  RELAY_OFFLINE_AFTER_MS,
  tradingDay,
  type PosCredit,
  type PosCustomer,
  type RelayCustomer,
  type RelayCustomers,
} from '@tably/domain';
import {
  ownCredit,
  type CashMovedEvent,
  type CreditApprover,
  type CustomerAddedEvent,
  type PaymentRecord,
} from '@tably/pos-core';
import { and, eq, gt, inArray, lte } from 'drizzle-orm';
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
  /** Added on this Relay's tablets, until the cloud's copy has them (`customer.added` events still in the outbox). */
  private added = new Map<string, RelayCustomer & { phone: string }>();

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
    await this.readAdded();
  }

  private async readAdded(): Promise<void> {
    const rows = await this.db
      .select({ payload: outbox.payload })
      .from(outbox)
      .where(and(eq(outbox.kind, 'customer.added'), gt(outbox.seq, this.held?.lastSeq ?? 0)));
    this.added = new Map();
    for (const r of rows) this.learn((r.payload as CustomerAddedEvent).customer);
  }

  /** Somebody a tablet just added (once its event is saved). */
  learn(c: { id: string; name: string; phone: string }): void {
    this.added.set(c.id, { ...c, isCompany: false, phoneEnd: phoneEndOf(c.phone), credit: null });
  }

  /**
   * Somebody already known by this phone number. This Relay keeps only the last digits of numbers from HQ, so there it
   * takes the same name too; anybody it misses is only in the list twice, never lost.
   */
  sameAs(input: { id: string; name: string; phone: string }): PosCustomer | null {
    const name = input.name.trim().toLowerCase();
    const c =
      this.byId.get(input.id) ??
      [...this.added.values()].find(
        (a) => a.id === input.id || phoneKey(a.phone) === phoneKey(input.phone),
      ) ??
      this.held?.customers.find(
        (k) => k.phoneEnd === phoneEndOf(input.phone) && k.name.trim().toLowerCase() === name,
      );
    return c
      ? { id: c.id, name: c.name, isCompany: c.isCompany, phoneEnd: c.phoneEnd, credit: null }
      : null;
  }

  private hold(held: Held | null) {
    this.held = held;
    this.byId = new Map(held?.customers.map((c) => [c.id, c]));
  }

  get version(): string | null {
    return this.held?.version ?? null;
  }

  /** The name to show on a bill; null once their details were deleted in HQ. */
  readonly nameOf = (id: string): string | null =>
    (this.byId.get(id) ?? this.added.get(id))?.name ?? null;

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
    await this.alone(async () => {
      await this.forgetNames();
      await this.readAdded();
    });
  }

  /** The cloud has them, so their details leave this Relay's outbox (kept a week): HQ can delete them on request. */
  private async forgetNames(): Promise<void> {
    const rows = await this.db
      .select({ id: outbox.id, payload: outbox.payload })
      .from(outbox)
      .where(
        and(
          eq(outbox.kind, 'customer.added'),
          eq(outbox.status, 'sent'),
          lte(outbox.seq, this.held?.lastSeq ?? 0),
        ),
      );
    for (const r of rows) {
      const { customer, ...event } = r.payload as CustomerAddedEvent;
      if (customer.name === undefined) continue;
      await this.db
        .update(outbox)
        .set({ payload: { ...event, customer: { id: customer.id } } })
        .where(eq(outbox.id, r.id));
    }
  }

  async clear(): Promise<void> {
    await this.alone(() => this.db.delete(hqCustomers));
    this.hold(null);
    this.added.clear();
  }

  /** What this Relay put on accounts, gave back to them or took in cash for them that the balances held do not count yet. */
  private async since(db: RelayDb): Promise<Map<string, number>> {
    const rows = await db
      .select({ payload: outbox.payload })
      .from(outbox)
      .where(
        and(
          inArray(outbox.kind, ['payment.captured', 'refund.issued', 'cash.moved']),
          gt(outbox.seq, this.held?.lastSeq ?? 0),
        ),
      );
    const own = new Map<string, number>();
    for (const r of rows) {
      const e = r.payload as {
        payment?: PaymentRecord;
        refund?: PaymentRecord;
        credit?: CashMovedEvent['credit'];
        movement?: CashMovedEvent['movement'];
      };
      if (e.credit && e.movement) {
        const { customerId } = e.credit;
        own.set(customerId, (own.get(customerId) ?? 0) - e.movement.amountMinor);
      }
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
    showsStaff = true,
  ): PosCredit | null {
    if (!c.credit || !this.held) return null;
    const { heldByHand, oldestDueOn, limitMinor, owedMinor } = c.credit;
    const staff = c.staff && { staff: { state: c.staff.state, shown: showsStaff } };
    // What a colleague owes is for people who may approve it.
    if (staff && !showsStaff)
      return { owedMinor: 0, limitMinor: 0, hold: null, mayBeOld: false, ...staff };
    return {
      owedMinor: owedMinor + (own.get(c.id) ?? 0),
      limitMinor,
      hold: creditHold({ heldByHand, oldestDueOn, holdDays: this.held.holdDays, today }),
      mayBeOld: Date.now() - this.held.checkedAt.getTime() > RELAY_OFFLINE_AFTER_MS,
      ...staff,
    };
  }

  /** Customers a search finds, for the till; colleagues only when somebody with an account is looked for. */
  async find(
    db: RelayDb,
    query: { q: string; credit: 'true' | 'false' },
    place: { timezone: string; dayRolloverHour: number },
    showsStaff: boolean,
  ): Promise<PosCustomer[]> {
    const own = await this.since(db);
    const today = tradingDay(new Date(), place.timezone, place.dayRolloverHour);
    const added = [...this.added.values()].filter((c) => !this.byId.has(c.id));
    return [...(this.held?.customers ?? []), ...added]
      .filter(
        (c) => (query.credit === 'false' ? !c.staff : c.credit) && matchesCustomer(c, query.q),
      )
      .slice(0, POS_CUSTOMERS_SHOWN)
      .map((c) => ({
        id: c.id,
        name: c.name,
        isCompany: c.isCompany,
        phoneEnd: c.phoneEnd,
        credit: this.creditOf(c, own, today, showsStaff),
        ...(c.staff ? { membershipIds: c.staff.membershipIds } : {}),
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

  /** A staff account of the person with this membership. */
  isOwn(id: string, membershipId: string): boolean {
    return this.byId.get(id)?.staff?.membershipIds.includes(membershipId) ?? false;
  }

  /** Nobody settles what they owe themselves (403 `OWN_CREDIT`). */
  assertNotOwn(id: string, membershipIds: (string | undefined)[], does: string): void {
    if (membershipIds.some((m) => m && this.isOwn(id, m))) throw ownCredit(does);
  }

  /** Whose PIN, or whose own word, lets a bill go on this account (like the cloud's `chargeAccount`). */
  approverOf(
    id: string,
    takenBy: { mid: string; perms: string[] },
    approvedBy: { membershipId: string } | null,
  ): CreditApprover {
    if (approvedBy) return this.isOwn(id, approvedBy.membershipId) ? 'own' : 'manager';
    return takenBy.perms.includes('customers:manage') && !this.isOwn(id, takenBy.mid)
      ? 'manager'
      : 'none';
  }

  isStaff(id: string): boolean {
    return this.byId.get(id)?.staff !== undefined;
  }

  /** Whose bill it can be: a customer, never a colleague. */
  customer(id: string): RelayCustomer {
    const c = this.known(id);
    if (c.staff) throw new RelayError(404, 'NOT_FOUND', 'Customer not found');
    return c;
  }

  known(id: string): RelayCustomer {
    const c = this.byId.get(id) ?? this.added.get(id);
    if (!c) throw new RelayError(404, 'NOT_FOUND', 'Customer not found');
    return c;
  }
}
