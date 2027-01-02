import { schema } from '@tably/db/pg';
import {
  computeTax,
  errorResponseSchema,
  ORDER_AUDIT_DAYS,
  ORDER_AUDIT_KINDS,
  ORDER_LIST_STATUSES,
  orderAuditQuerySchema,
  orderAuditSchema,
  orderAuditSignOffInputSchema,
  orderListQuerySchema,
  orderListSchema,
  discountLabel,
  relayEventLabel,
  uuidSchema,
  type OrderAudit,
  type OrderAuditItem,
  type OrderAuditKind,
  type OrderList,
  type OrderListRow,
  type OrderListStatus,
  type GivenDiscount,
} from '@tably/domain';
import { discountRows } from '@tably/pos-core';
import { eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AccessClaims } from '../auth/claims';
import { conflict } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { forbidden, notFound } from '../errors';
import { loadOrders } from './orders';
import { placesOf, scopeOf } from './reports';

const { memberships, orderAuditSignoffs, orderLines, orders, refundLines, users } = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const params = z.object({ businessId: uuidSchema });

const uuids = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
const texts = (all: readonly string[]) =>
  sql.join(
    all.map((t) => sql`${t}`),
    sql`, `,
  );
const allOf = (parts: readonly (SQL | null)[]) =>
  sql.join(
    parts.filter((p): p is SQL => p !== null),
    sql` and `,
  );
/** A timestamp as the API writes them. */
const iso = (column: SQL) =>
  sql`to_char(${column} at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/** "%" and "_" typed in a search are themselves. */
export const likeText = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** An item of the inbox before the person asking is taken into account. */
interface AuditRow extends Record<string, unknown> {
  kind: OrderAuditKind;
  id: string;
  at: string;
  location_id: string;
  order_id: string | null;
  order_number: number | null;
  /** Void: the item; sync: the event's type; flag: what happened. */
  text: string;
  quantity: number | null;
  unit_minor: string | null;
  rate_ppm: number | null;
  /** Refund: amount with tips. */
  amount: string | null;
  reason: string | null;
  by_name: string | null;
  by_membership: string | null;
  approved_by: string | null;
  asked_by: string | null;
  open_problem: boolean;
  signed_by: string | null;
  signed_at: string | null;
  signed_note: string | null;
  signed_own: boolean | null;
}

/**
 * Everything the inbox can hold at these locations, joined to its sign-off (`s`). What waited longer than
 * `ORDER_AUDIT_DAYS` drops out, except a sync problem still open; what was signed off stays for ever.
 */
function auditItems(locationIds: readonly string[]) {
  const at = uuids(locationIds);
  const recent = (column: SQL) =>
    sql`${column} >= now() - make_interval(days => ${ORDER_AUDIT_DAYS})`;
  const signed = (kind: OrderAuditKind, column: SQL) =>
    sql`exists (select 1 from order_audit_signoffs g where g.kind = ${kind} and g.source_id = ${column})`;
  return sql`(
    select 'void' as kind, ol.id, ol.voided_at as at, o.location_id, o.id as order_id, o.order_number,
      ol.name as text, ol.quantity, ol.unit_price_minor as unit_minor, ol.tax_rate_ppm as rate_ppm,
      null::bigint as amount, ol.void_reason as reason, ol.voided_by_name as by_name,
      null::uuid as by_membership, ol.void_approved_by_name as approved_by, false as open_problem
    from order_lines ol
    join orders o on o.id = ol.order_id
    where o.location_id in (${at}) and ol.status = 'void' and ol.voided_at is not null
      and (${recent(sql`ol.voided_at`)} or ${signed('void', sql`ol.id`)})
    union all
    select 'refund', p.id, p.created_at, p.location_id, o.id, o.order_number,
      p.method, null, null, null, p.amount_minor + p.tip_minor, p.reason, p.taken_by_name,
      p.taken_by_membership_id, p.approved_by_name, false
    from payments p
    join orders o on o.id = p.order_id
    where p.location_id in (${at}) and p.kind = 'refund'
      and (${recent(sql`p.created_at`)} or ${signed('refund', sql`p.id`)})
    union all
    (select distinct on (d.given->>'id') 'discount', (d.given->>'id')::uuid, (d.given->>'at')::timestamptz, o.location_id, o.id, o.order_number,
      d.given::text, null, null, null, null, d.given->>'reason', d.given->>'byName', null,
      d.given->>'approvedByName', false
    from orders o
    cross join lateral (
      select o.discount as given
      union all
      select ol.discount from order_lines ol where ol.order_id = o.id and ol.status <> 'void'
      union all
      -- Gone along with items that moved to another bill.
      select s->'given' from order_lines ol
      cross join lateral jsonb_array_elements(ol.carried->'shares') s
      where ol.order_id = o.id and ol.status <> 'void' and ol.carried is not null
    ) d
    where o.location_id in (${at}) and o.status <> 'void' and d.given is not null
      and jsonb_typeof(d.given) = 'object'
      and (jsonb_typeof(d.given->'limit') = 'null' or (d.given->>'afterBill')::boolean)
      and (${recent(sql`(d.given->>'at')::timestamptz`)}
        or ${signed('discount', sql`(d.given->>'id')::uuid`)})
    order by d.given->>'id', o.opened_at, o.id)
    union all
    select 'sync', q.id, q.occurred_at, q.location_id, o.id, o.order_number,
      q.type, null, null, null, null, coalesce('Tably''s version kept: ' || q.kept_reason, q.reason), q.resolved_by_name, null, null, q.status = 'open'
    from sync_quarantine q
    left join orders o on o.id::text = q.aggregate_id
    where q.location_id in (${at})
      and (q.status = 'open' or ${recent(sql`q.quarantined_at`)} or ${signed('sync', sql`q.id`)})
    union all
    select 'flag', a.id, a.occurred_at, a.location_id, null, null,
      a.summary, null, null, null, null, null, a.actor_name, a.membership_id, null, false
    from audit_log a
    where a.location_id in (${at})
      and (${recent(sql`a.occurred_at`)} or ${signed('flag', sql`a.id`)})
  ) x
  left join order_audit_signoffs s on s.kind = x.kind and s.source_id = x.id`;
}

/** Who is asking: nobody signs off their own void, refund or flagged change, except an owner. */
interface Signer {
  membershipId: string;
  name: string;
  /** Every membership of this person here, as a refund names one of them. */
  mine: ReadonlySet<string>;
  isOwner: boolean;
}

async function signerOf(tx: Tx, c: AccessClaims): Promise<Signer> {
  const [me] = await tx
    .select({ name: users.displayName })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.id, c.mid));
  const mine = await tx
    .select({ id: memberships.id })
    .from(memberships)
    .where(eq(memberships.userId, c.sub));
  return {
    membershipId: c.mid,
    name: me?.name ?? 'A manager',
    mine: new Set(mine.map((m) => m.id)),
    isOwner: c.role === 'owner',
  };
}

/** A void keeps only the name of who did it, so names decide there; a namesake then has to ask someone else too. */
const isOwn = (r: AuditRow, who: Signer): boolean =>
  r.kind !== 'sync' &&
  (r.by_membership ? who.mine.has(r.by_membership) : r.by_name !== null && r.by_name === who.name);

const blockOf = (r: AuditRow, who: Signer): OrderAuditItem['blocked'] =>
  r.open_problem ? 'not_fixed' : isOwn(r, who) && !who.isOwner ? 'own' : null;

/** Orders (every order of a range) and the order audit inbox. */
export const orderListRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.get(
    '/businesses/:businessId/orders',
    {
      preHandler: app.requirePermission('reports:read'),
      schema: {
        tags: ['orders'],
        summary: 'Every order of a range of trading days, newest first',
        security: bearer,
        params,
        querystring: orderListQuerySchema,
        response: { 200: orderListSchema, ...errors },
      },
    },
    async (req): Promise<OrderList> =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const { from, to, status, type, channel, membershipId, q, offset, limit } = req.query;
        const places = await scopeOf(tx, req.user, businessId, req.query);
        const online = sql`exists (select 1 from online_orders w where w.order_id = o.id or w.relay_order_id = o.id)`;
        const standing = sql`case when o.status = 'paid' and exists (
          select 1 from payments p where p.order_id = o.id and p.kind = 'refund')
          then 'refunded' else o.status end`;
        const number = /^#?(\d{1,9})$/.exec(q ?? '')?.[1];
        const base = [
          sql`o.location_id in (${uuids(places.map((l) => l.id))})`,
          sql`o.trading_day between ${from} and ${to}`,
        ];
        const filters = allOf([
          ...base,
          type ? sql`o.type = ${type}` : null,
          channel ? sql`${online} = ${channel === 'online'}` : null,
          membershipId ? sql`o.opened_by_membership_id = ${membershipId}::uuid` : null,
          q
            ? number
              ? sql`(o.order_number = ${Number(number)} or t.name = ${q})`
              : sql`t.name ilike ${likeText(q)}`
            : null,
        ]);
        const source = sql`orders o left join dining_tables t on t.id = o.table_id`;
        const sums = await tx.execute<{ standing: OrderListStatus; n: string }>(
          sql`select ${standing} as standing, count(*) as n from ${source} where ${filters} group by 1`,
        );
        const counts = Object.fromEntries(
          ORDER_LIST_STATUSES.map((s) => [
            s,
            Number(sums.rows.find((r) => r.standing === s)?.n ?? 0),
          ]),
        ) as OrderList['counts'];
        const page = await tx.execute<{ id: string; standing: OrderListStatus; online: boolean }>(
          sql`select o.id, ${standing} as standing, ${online} as online from ${source}
            where ${filters} ${status ? sql`and ${standing} = ${status}` : sql``}
            order by o.opened_at desc, o.id desc limit ${limit} offset ${offset}`,
        );
        const rows = page.rows.length
          ? await tx
              .select()
              .from(orders)
              .where(
                inArray(
                  orders.id,
                  page.rows.map((r) => r.id),
                ),
              )
          : [];
        const byId = new Map((await loadOrders(tx, rows)).map((o) => [o.id, o]));
        const staff = await tx.execute<{ id: string; name: string }>(
          sql`select o.opened_by_membership_id as id, max(o.opened_by_name) as name from orders o
            where ${allOf(base)} group by 1 order by 2`,
        );
        return {
          businessId,
          locations: places.map((l) => ({ id: l.id, name: l.name })),
          from,
          to,
          rows: page.rows.map((r): OrderListRow => {
            const o = byId.get(r.id)!;
            const place = places.find((l) => l.id === o.locationId)!;
            return {
              id: o.id,
              orderNumber: o.orderNumber,
              tradingDay: o.tradingDay,
              openedAt: o.openedAt,
              closedAt: o.closedAt,
              timezone: place.timezone,
              locationName: place.name,
              type: o.type,
              channel: r.online ? 'online' : 'venue',
              tableName: o.tableName,
              covers: o.covers,
              openedByName: o.openedByName ?? 'Unknown',
              mergedInto: o.mergedInto ?? null,
              items: o.lines.reduce((n, l) => n + (l.status === 'void' ? 0 : l.quantity), 0),
              status: r.standing,
              totalMinor: o.totalMinor,
              tipsMinor: o.tipsMinor,
              refundedMinor: o.refundedMinor + o.refundedTipsMinor,
              balanceMinor: o.status === 'open' ? o.balanceMinor : 0,
            };
          }),
          total: status ? counts[status] : Object.values(counts).reduce((n, c) => n + c, 0),
          offset,
          limit,
          counts,
          staff: staff.rows,
        };
      }),
  );

  // Everyone who may approve a void: the inbox is their second look.
  const guard = app.requirePermission('orders:void');

  app.get(
    '/businesses/:businessId/order-audit',
    {
      preHandler: guard,
      schema: {
        tags: ['orders'],
        summary:
          'Voids, refunds, Relay sync problems and flagged changes to sign off, or signed off',
        security: bearer,
        params,
        querystring: orderAuditQuerySchema,
        response: { 200: orderAuditSchema, ...errors },
      },
    },
    async (req): Promise<OrderAudit> =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const { locationId, view, kind, offset, limit } = req.query;
        const places = await placesOf(tx, req.user, businessId, locationId);
        const items = auditItems(places.map((l) => l.id));
        const where = allOf([
          view === 'open' ? sql`s.id is null` : sql`s.id is not null`,
          kind ? sql`x.kind = ${kind}` : null,
        ]);
        const sums = await tx.execute<{ kind: OrderAuditKind; waiting: string; signed: string }>(
          sql`select x.kind, count(*) filter (where s.id is null) as waiting, count(s.id) as signed
            from ${items} group by 1`,
        );
        const page = await tx.execute<AuditRow>(sql`
          select x.kind, x.id, ${iso(sql`x.at`)} as at, x.location_id, x.order_id, x.order_number, x.text,
            x.quantity, x.unit_minor, x.rate_ppm, x.amount, x.reason, x.by_name, x.by_membership,
            x.approved_by, x.open_problem,
            case when x.kind = 'void' then (select l.void_asked_by_name from order_lines l where l.id = x.id) end as asked_by, s.signed_by_name as signed_by,
            ${iso(sql`s.signed_at`)} as signed_at, s.note as signed_note, s.own as signed_own
          from ${items} where ${where}
          order by ${view === 'open' ? sql`x.open_problem desc, x.at desc` : sql`s.signed_at desc`}, x.id
          limit ${limit} offset ${offset}`);
        const refundIds = page.rows.filter((r) => r.kind === 'refund').map((r) => r.id);
        const parts = refundIds.length
          ? await tx
              .select({
                paymentId: refundLines.paymentId,
                name: orderLines.name,
                quantity: refundLines.quantity,
              })
              .from(refundLines)
              .innerJoin(orderLines, eq(orderLines.id, refundLines.orderLineId))
              .where(inArray(refundLines.paymentId, refundIds))
              .orderBy(orderLines.createdAt)
          : [];
        const discounted = page.rows.filter((r) => r.kind === 'discount').map((r) => r.id);
        // Items that moved took their share along: one discount can be on more than one bill.
        const bills = discounted.length
          ? await loadOrders(
              tx,
              await tx
                .select()
                .from(orders)
                .where(
                  sql`${orders.locationId} in (${uuids(places.map((l) => l.id))}) and ${orders.status} <> 'void' and (
                    ${orders.discount}->>'id' in (${texts(discounted)}) or exists (
                      select 1 from order_lines ol where ol.order_id = ${orders.id} and (
                        ol.discount->>'id' in (${texts(discounted)}) or exists (
                          select 1 from jsonb_array_elements(ol.carried->'shares') s
                          where s->'given'->>'id' in (${texts(discounted)})))))`,
                ),
            )
          : [];
        /** What each discount on those bills comes to now, by its own id. */
        const given = new Map<string, ReturnType<typeof discountRows>[number]>();
        for (const d of bills.flatMap(discountRows)) {
          const had = given.get(d.given.id);
          given.set(d.given.id, { ...d, amountMinor: d.amountMinor + (had?.amountMinor ?? 0) });
        }
        const who = await signerOf(tx, req.user);
        const whatOf = (r: AuditRow): string => {
          if (r.kind === 'void') return `${r.text} × ${r.quantity}`;
          if (r.kind === 'sync') return relayEventLabel(r.text);
          if (r.kind === 'flag') return r.text;
          if (r.kind === 'discount') {
            const d = JSON.parse(r.text) as GivenDiscount;
            const on = given.get(r.id)?.line?.name;
            return `${discountLabel(d)}${on ? ` on ${on}` : ''}${d.afterBill ? ' · after the bill was asked for' : ''}`;
          }
          const back = parts.filter((p) => p.paymentId === r.id);
          return back.map((p) => `${p.name} × ${p.quantity}`).join(', ') || 'Tip only';
        };
        const count = (r: { waiting: string; signed: string }) =>
          Number(view === 'open' ? r.waiting : r.signed);
        return {
          businessId,
          view,
          rows: page.rows.map((r): OrderAuditItem => {
            const place = places.find((l) => l.id === r.location_id)!;
            return {
              kind: r.kind,
              id: r.id,
              at: r.at,
              timezone: place.timezone,
              locationId: place.id,
              locationName: place.name,
              orderId: r.order_id,
              orderNumber: r.order_number,
              what: whatOf(r),
              amountMinor:
                r.kind === 'void'
                  ? computeTax(Number(r.unit_minor) * Number(r.quantity), Number(r.rate_ppm))
                      .grossMinor
                  : r.kind === 'discount'
                    ? (given.get(r.id)?.amountMinor ?? 0)
                    : r.amount === null
                      ? null
                      : Number(r.amount),
              reason: r.reason,
              byName: r.by_name,
              approvedByName: r.approved_by,
              askedByName: r.asked_by,
              blocked: r.signed_by === null ? blockOf(r, who) : null,
              signOff:
                r.signed_by === null || r.signed_at === null
                  ? null
                  : {
                      byName: r.signed_by,
                      at: r.signed_at,
                      note: r.signed_note,
                      own: r.signed_own ?? false,
                    },
            };
          }),
          total: sums.rows
            .filter((r) => !kind || r.kind === kind)
            .reduce((n, r) => n + count(r), 0),
          offset,
          limit,
          waiting: Object.fromEntries(
            ORDER_AUDIT_KINDS.map((k) => [
              k,
              Number(sums.rows.find((r) => r.kind === k)?.waiting ?? 0),
            ]),
          ) as OrderAudit['waiting'],
        };
      }),
  );

  app.post(
    '/businesses/:businessId/order-audit/sign-offs',
    {
      preHandler: guard,
      schema: {
        tags: ['orders'],
        summary: 'Sign off items of the audit inbox: all of them or none; ones already signed stay',
        security: bearer,
        params,
        body: orderAuditSignOffInputSchema,
        response: { 200: z.object({ signed: z.number().int() }), ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const places = await placesOf(tx, req.user, req.params.businessId, undefined);
        const asked = [...new Map(req.body.items.map((i) => [`${i.kind}:${i.id}`, i])).values()];
        const found = await tx.execute<AuditRow>(sql`
          select x.*, s.signed_by_name as signed_by from ${auditItems(places.map((l) => l.id))}
          where (x.kind, x.id) in (${sql.join(
            asked.map((i) => sql`(${i.kind}, ${i.id}::uuid)`),
            sql`, `,
          )})`);
        // Another location's, another organisation's, or long out of the inbox: all look the same from here.
        if (found.rows.length !== asked.length) throw notFound('That is not in the inbox any more');
        const todo = found.rows.filter((r) => r.signed_by === null);
        const who = await signerOf(tx, req.user);
        const blocks = todo.map((r) => blockOf(r, who));
        if (blocks.includes('not_fixed'))
          throw conflict(
            'A sync problem can be signed off once it is fixed: retry it under Relay sync',
            'SYNC_NOT_FIXED',
          );
        if (blocks.includes('own'))
          throw forbidden('Someone else must sign off what you did yourself', 'OWN_ACTION');
        if (todo.length === 0) return { signed: 0 };
        const rows = await tx
          .insert(orderAuditSignoffs)
          .values(
            todo.map((r) => ({
              orgId: req.user.org,
              locationId: r.location_id,
              kind: r.kind,
              sourceId: r.id,
              signedByMembershipId: who.membershipId,
              signedByName: who.name,
              note: req.body.note || null,
              own: isOwn(r, who),
            })),
          )
          // Two managers at once: the first one's stands.
          .onConflictDoNothing()
          .returning({ id: orderAuditSignoffs.id });
        return { signed: rows.length };
      }),
  );
};
