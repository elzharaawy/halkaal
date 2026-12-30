import {
  NOTIFICATION_COUNT_MAX,
  NOTIFICATION_KIND,
  NOTIFICATION_NEW_DAYS,
  notificationCursor,
  notificationKindsFor,
  tradingDay,
  type Notification,
  type NotificationKind,
  type NotificationType,
} from '@tably/domain';
import { sql, type SQL } from 'drizzle-orm';
import type { AccessClaims } from '../auth/claims';
import type { Tx } from '../db';

/*
 * What the bell tells of, read from the records themselves (the order audit inbox works the same way). Each source says
 *  - `live`: it still matters. An order that was answered or a device that is back is new to nobody;
 *  - `waits`: somebody has to answer it. Those are shown however old they are; the rest from the day notifications began, or
 *    the day this person joined.
 * One query, one branch per kind the person may see, each with an index on its place and time.
 */

interface Source {
  from: SQL;
  id: SQL;
  at: SQL;
  /** Null: a request about the whole business. */
  location: SQL | null;
  business: SQL;
  /** What is one at all, besides who may see it. */
  where?: SQL;
  live?: SQL;
  waits?: SQL;
  subject?: SQL;
  subjectId?: SQL;
  amount?: SQL;
  orderId?: SQL;
  orderNumber?: SQL;
  by?: SQL;
  outcome?: SQL;
  data?: SQL;
}

const iso = (column: SQL, digits: 'MS' | 'US' = 'MS') =>
  sql`to_char(${column} at time zone 'utc', ${sql.raw(`'YYYY-MM-DD"T"HH24:MI:SS.${digits}"Z"'`)})`;

const event = (kind: NotificationKind, more: Partial<Source> = {}): Source => ({
  from: sql`notification_events e`,
  id: sql`e.id`,
  at: sql`e.at`,
  location: sql`e.location_id`,
  business: sql`e.business_id`,
  where: sql`e.kind = ${sql.raw(`'${kind}'`)}`,
  subject: sql`e.subject`,
  subjectId: sql`e.subject_id`,
  data: sql`e.data`,
  ...more,
});

/** A write-off or a debt to move: for whoever may answer it, so not for who asked, nor about their own debt. */
const request = (
  table: 'write_off_requests' | 'credit_transfers',
  own: SQL,
  me: string,
): Source => ({
  from: sql`${sql.raw(table)} r`,
  id: sql`r.id`,
  at: sql`r.asked_at`,
  location: null,
  business: sql`r.business_id`,
  where: sql`r.asked_by_user_id <> ${me}::uuid and not (${own})`,
  live: sql`r.status = 'waiting'`,
  waits: sql`r.status = 'waiting'`,
  amount: sql`r.amount_minor`,
  by: sql`r.asked_by_name`,
  outcome: sql`case r.status when 'approved' then 'approved by ' || r.decided_by_name
    when 'rejected' then 'turned down by ' || r.decided_by_name when 'withdrawn' then 'withdrawn' end`,
});

function sourceOf(kind: NotificationKind, c: AccessClaims, now: string): Source {
  const me = c.sub;
  switch (kind) {
    case 'low_stock':
      return event(kind, {
        live: sql`exists (select 1 from stock_levels l join stock_items i on i.id = l.stock_item_id
          where l.location_id = e.location_id and l.stock_item_id = e.subject_id
            and i.is_active and l.qty_milli < i.par_milli)`,
      });
    case 'device_offline': {
      const back = sql`exists (select 1 from notification_events b
        where b.kind = 'device_online' and b.subject_id = e.subject_id and b.dedupe_key = e.id::text)`;
      return event(kind, {
        live: sql`not ${back} and exists (select 1 from devices d where d.id = e.subject_id and d.revoked_at is null)`,
        outcome: sql`case when ${back} then 'back online' end`,
      });
    }
    case 'device_online':
    case 'printer_problem':
      return event(kind);
    case 'online_order': {
      // Nobody answered in time: expired, also before the job has said so.
      const waiting = sql`(o.status = 'pending' and o.expires_at > ${now}::timestamptz)`;
      return {
        from: sql`online_orders o`,
        id: sql`o.id`,
        at: sql`o.created_at`,
        location: sql`o.location_id`,
        business: sql`o.business_id`,
        live: waiting,
        waits: waiting,
        // The guest's name, phone and note stay out.
        amount: sql`o.total_minor`,
        outcome: sql`case when ${waiting} then null when o.status in ('pending', 'expired') then 'expired'
          when o.status = 'not_collected' then 'not collected' when o.status = 'accepted' then 'accepted'
          else 'rejected' end`,
        data: sql`jsonb_build_object('pickupAt', ${iso(sql`o.pickup_at`)},
          'items', (select coalesce(sum((l->>'quantity')::int), 0) from jsonb_array_elements(o.lines) l))`,
      };
    }
    case 'sync_problem':
      return {
        from: sql`sync_quarantine q`,
        id: sql`q.id`,
        at: sql`q.quarantined_at`,
        location: sql`q.location_id`,
        business: sql`(select l.business_id from locations l where l.id = q.location_id)`,
        // What only waits behind the first problem is not one of its own.
        where: sql`q.reason_code <> 'HELD_BEHIND'`,
        live: sql`q.status = 'open'`,
        waits: sql`q.status = 'open'`,
        subject: sql`q.type`,
        outcome: sql`case when q.status <> 'open' then 'fixed' end`,
      };
    case 'write_off':
      return request(
        'write_off_requests',
        sql`is_own_staff_account(r.customer_id, ${me}::uuid)`,
        me,
      );
    case 'credit_transfer':
      return request(
        'credit_transfers',
        sql`is_own_staff_account(r.from_customer_id, ${me}::uuid) or is_own_staff_account(r.to_customer_id, ${me}::uuid)`,
        me,
      );
    case 'pin_refused':
      return {
        from: sql`approval_alerts a`,
        id: sql`a.id`,
        at: sql`a.refused_at`,
        location: sql`a.location_id`,
        business: sql`(select l.business_id from locations l where l.id = a.location_id)`,
        live: sql`a.seen_at is null`,
        waits: sql`a.seen_at is null`,
        subject: sql`a.table_name`,
        amount: sql`a.amount_minor`,
        // The order may be held back by a sync problem: there is no such order here then.
        orderId: sql`(select o.id from orders o where o.id = a.order_id)`,
        orderNumber: sql`a.order_number`,
        by: sql`a.staff_name`,
        outcome: sql`case when a.seen_at is not null then 'seen by ' || a.seen_by_name end`,
      };
    case 'refund':
      return {
        from: sql`payments p join orders o on o.id = p.order_id`,
        id: sql`p.id`,
        at: sql`p.created_at`,
        location: sql`p.location_id`,
        business: sql`p.business_id`,
        // One refund paid back two ways (cash and card, or to an account) is two rows of one moment.
        where: sql`p.kind = 'refund' and not exists (select 1 from payments f where f.order_id = p.order_id
          and f.kind = 'refund' and f.created_at = p.created_at and f.id < p.id)`,
        amount: sql`(select sum(f.amount_minor + f.tip_minor) from payments f where f.order_id = p.order_id
          and f.kind = 'refund' and f.created_at = p.created_at)`,
        orderId: sql`o.id`,
        orderNumber: sql`o.order_number`,
        by: sql`p.taken_by_name`,
      };
  }
}

const YES = sql`true`;
const NO = sql`false`;

/** What of a kind this person may see, and whether it is new to them. */
function rules(kind: NotificationKind, c: AccessClaims, now: string) {
  const s = sourceOf(kind, c, now);
  const waits = s.waits ?? NO;
  const place = s.location
    ? c.lid
      ? sql`${s.location} = ${c.lid}::uuid`
      : c.bid
        ? sql`${s.location} in (select id from locations where business_id = ${c.bid}::uuid)`
        : sql`${s.location} in (select id from locations)`
    : c.bid
      ? sql`${s.business} = ${c.bid}::uuid`
      : sql`${s.business} in (select id from businesses)`;
  const mine = sql`${place} and ${s.where ?? YES}`;
  const read = sql`exists (select 1 from notification_reads r2 where r2.membership_id = ${c.mid}::uuid
    and r2.kind = ${sql.raw(`'${kind}'`)} and r2.source_id = ${s.id})`;
  const recent = sql`${s.at} >= greatest((select since from me), ${now}::timestamptz - make_interval(days => ${NOTIFICATION_NEW_DAYS}))`;
  return {
    s,
    /** In the list. */
    shown: sql`${mine} and (${s.at} >= (select since from me) or ${waits})`,
    unread: sql`${mine} and ${s.live ?? YES} and (${recent} or ${waits}) and not ${read}`,
    isUnread: sql`(${s.live ?? YES} and (${recent} or ${waits}) and not ${read})`,
  };
}

/** Nothing from before notifications began here, or before this person joined. */
const me = (c: AccessClaims) => sql`with me as (
  select greatest(o.notifications_from, m.created_at) as since
  from memberships m join organisations o on o.id = m.org_id where m.id = ${c.mid}::uuid)`;

const literal = (kind: NotificationKind) => sql.raw(`'${kind}'::text`);
const union = (parts: SQL[]) => sql.join(parts, sql` union all `);

/** The bell's number: one query, that stops counting at `NOTIFICATION_COUNT_MAX`. */
export function unreadQuery(c: AccessClaims, kinds: readonly NotificationKind[], now: Date): SQL {
  const at = now.toISOString();
  return sql`${me(c)} select count(*)::int as n from (select 1 from (${union(
    kinds.map((kind) => {
      const { s, unread } = rules(kind, c, at);
      return sql`(select 1 from ${s.from} where ${unread} limit ${NOTIFICATION_COUNT_MAX})`;
    }),
  )}) y limit ${NOTIFICATION_COUNT_MAX}) x`;
}

const kindsOf = (c: AccessClaims) =>
  notificationKindsFor({ permissions: c.perms, locationId: c.lid });

/** How many are new to this person; null when their role hears of nothing. */
export async function countUnread(
  tx: Tx,
  c: AccessClaims,
  now = new Date(),
): Promise<number | null> {
  const kinds = kindsOf(c);
  if (kinds.length === 0) return null;
  const { rows } = await tx.execute<{ n: number }>(unreadQuery(c, kinds, now));
  return rows[0]!.n;
}

interface Row extends Record<string, unknown> {
  kind: NotificationKind;
  id: string;
  at: string;
  cursor_at: string;
  location_id: string | null;
  business_id: string;
  unread: boolean;
  subject: string | null;
  subject_id: string | null;
  amount: string | null;
  order_id: string | null;
  order_number: number | null;
  by_name: string | null;
  outcome: string | null;
  data: Record<string, string | number> | null;
}

export interface FeedQuery {
  view?: 'all' | 'unread';
  type?: NotificationType;
  before?: string;
  limit: number;
  /** Only these, when they are this person's to see. */
  items?: readonly { kind: NotificationKind; id: string }[];
}

/** Notifications, newest first, with where the next page starts. */
export async function loadNotifications(
  tx: Tx,
  c: AccessClaims,
  q: FeedQuery,
  now = new Date(),
): Promise<{ rows: Notification[]; next: string | null }> {
  const at = now.toISOString();
  const kinds = kindsOf(c).filter(
    (k) =>
      (!q.type || NOTIFICATION_KIND[k].type === q.type) &&
      (!q.items || q.items.some((i) => i.kind === k)),
  );
  if (kinds.length === 0) return { rows: [], next: null };
  const from = q.before ? notificationCursor(q.before) : null;
  const parts = kinds.map((kind) => {
    const { s, shown, unread, isUnread } = rules(kind, c, at);
    const ids = q.items?.filter((i) => i.kind === kind).map((i) => sql`${i.id}::uuid`);
    const nothing = sql`null`;
    return sql`(select ${literal(kind)} as kind, ${s.id} as id, ${s.at} as at, ${s.location ?? nothing}::uuid as location_id,
      ${s.business} as business_id, ${isUnread} as unread, ${s.subject ?? nothing}::text as subject,
      ${s.subjectId ?? nothing}::uuid as subject_id, ${s.amount ?? nothing}::bigint as amount,
      ${s.orderId ?? nothing}::uuid as order_id, ${s.orderNumber ?? nothing}::int as order_number,
      ${s.by ?? nothing}::text as by_name, ${s.outcome ?? nothing}::text as outcome, ${s.data ?? nothing}::jsonb as data
      from ${s.from} where ${q.view === 'unread' ? unread : shown}
      ${from ? sql`and (${s.at}, ${s.id}) < (${from.at}::timestamptz, ${from.id}::uuid)` : sql``}
      ${ids ? sql`and ${s.id} in (${sql.join(ids, sql`, `)})` : sql``}
      order by ${s.at} desc, ${s.id} desc limit ${q.limit + 1})`;
  });
  const { rows } = await tx.execute<Row>(sql`${me(c)}
    select x.*, ${iso(sql`x.at`)} as at, ${iso(sql`x.at`, 'US')} as cursor_at from (${union(parts)}) x
    order by x.at desc, x.id desc limit ${q.limit + 1}`);
  const page = rows.slice(0, q.limit);
  // A request about the whole business is told on the clock of its first venue.
  const { rows: places } = await tx.execute<{
    id: string;
    business_id: string;
    name: string;
    timezone: string;
    day_rollover_hour: number;
  }>(
    sql`select id, business_id, name, timezone, day_rollover_hour from locations order by kind desc, created_at, id`,
  );
  const last = page.at(-1);
  return {
    rows: page.map((r): Notification => {
      const place =
        places.find((l) => l.id === r.location_id) ??
        places.find((l) => l.business_id === r.business_id)!;
      const day = (t: Date) => tradingDay(t, place.timezone, place.day_rollover_hour);
      return {
        kind: r.kind,
        id: r.id,
        at: r.at,
        today: day(new Date(r.at)) === day(now),
        unread: r.unread,
        businessId: r.business_id,
        locationId: r.location_id,
        locationName: r.location_id ? place.name : null,
        timezone: place.timezone,
        subject: r.subject,
        subjectId: r.subject_id,
        amountMinor: r.amount === null ? null : Number(r.amount),
        orderId: r.order_id,
        orderNumber: r.order_number,
        byName: r.by_name,
        outcome: r.outcome,
        data: r.data ?? {},
      };
    }),
    next: rows.length > q.limit && last ? `${last.cursor_at}_${last.id}` : null,
  };
}

/** Read by this person: these, or everything that was new to them up to a moment. Reading again changes nothing. */
export async function markRead(
  tx: Tx,
  c: AccessClaims,
  items: readonly { kind: NotificationKind; id: string }[],
): Promise<void> {
  if (items.length === 0) return;
  await tx.execute(
    sql`insert into notification_reads (org_id, membership_id, kind, source_id) values ${sql.join(
      items.map((i) => sql`(${c.org}::uuid, ${c.mid}::uuid, ${i.kind}, ${i.id}::uuid)`),
      sql`, `,
    )} on conflict do nothing`,
  );
}

/** `until` is a time the list showed, to the millisecond. */
export async function markAllRead(tx: Tx, c: AccessClaims, until: string): Promise<void> {
  const kinds = kindsOf(c);
  if (kinds.length === 0) return;
  const now = new Date().toISOString();
  const parts = kinds.map((kind) => {
    const { s, unread } = rules(kind, c, now);
    return sql`(select ${literal(kind)}, ${s.id} from ${s.from} where ${unread}
      and date_trunc('milliseconds', ${s.at}) <= ${until}::timestamptz)`;
  });
  await tx.execute(sql`${me(c)} insert into notification_reads (org_id, membership_id, kind, source_id)
    select ${c.org}::uuid, ${c.mid}::uuid, x.kind, x.id from (${union(parts)}) x (kind, id) on conflict do nothing`);
}
