/*
 * Guest e-mail (phase 7 slice 9): a guest who gave an address at checkout gets two e-mails, "accepted" and "ready", and
 * nothing else. Driven from the database, never from the request that changed the order:
 *   - due mails are found from the online order and its POS order (accepted; every kitchen ticket done = ready), so a
 *     cloud accept, a Relay's claim, a bump on the cloud's kitchen display or a Relay's synced bump all lead here;
 *   - each is claimed first (`online_order_mails`, unique per order and kind, in its own transaction), then sent outside
 *     any transaction, then marked sent or failed: a guest never gets one twice, and a mail failure never touches the
 *     order (it is caught, logged without the address and recorded);
 *   - the cloud's accept and bump routes kick a run after their transaction commits; the BullMQ `online-guest-mail` job
 *     catches the rest (Relay events) every 30 seconds.
 * Only orders accepted in the last day are looked at; anonymised orders have no address left.
 */
import { schema } from '@tably/db/pg';
import { GUEST_DATA_RETENTION_DAYS } from '@tably/domain';
import { and, eq, gte, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { withTenant, type Db } from '../db';
import type { Mailer } from '../mail';
import { tokenOf } from './online-orders';

const { onlineOrders, onlineOrderMails, storefronts, locations, orders, kitchenTickets } = schema;

/** Orders accepted longer ago than this get no mail any more (a ticket bumped days later is not "ready" news). */
export const GUEST_MAIL_WINDOW_MS = 24 * 60 * 60 * 1000;
export type GuestMailKind = 'accepted' | 'ready';

export interface GuestMailDeps {
  db: Db;
  mailer: Mailer;
  /** `STATUS_LINK_KEYS`: the mail links the guest's status page when its key is still listed. */
  statusKeys: string[];
  /** Where the storefront lives (`STOREFRONT_URL`). */
  storefrontUrl: string;
  log?: FastifyBaseLogger;
}

interface DueMail {
  mailId: string;
  kind: GuestMailKind;
  onlineOrderId: string;
  to: string;
  subject: string;
  text: string;
}

const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;

function pickupLabel(at: Date, timezone: string, now: Date): string {
  const day = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: timezone });
  const time = at.toLocaleTimeString('en-US', {
    timeZone: timezone,
    hour: 'numeric',
    minute: '2-digit',
  });
  if (day(at) === day(now)) return `today at ${time}`;
  if (day(at) === day(new Date(now.getTime() + 86_400_000))) return `tomorrow at ${time}`;
  return `${at.toLocaleDateString('en-US', { timeZone: timezone, weekday: 'long', month: 'long', day: 'numeric' })} at ${time}`;
}

/** The e-mail's subject and text (plain text: nothing the guest typed is ever read as HTML). */
export function guestMailText(
  kind: GuestMailKind,
  m: {
    guestName: string;
    storeName: string;
    locationName: string;
    orderNumber: number | null;
    pickup: string;
    link: string | null;
  },
): { subject: string; text: string } {
  const number = m.orderNumber === null ? '' : ` #${m.orderNumber}`;
  const body =
    kind === 'accepted'
      ? `${m.storeName} accepted your order${number}. Pick it up ${m.pickup} at ${m.locationName}. You pay when you pick it up.`
      : `Your order${number} is ready to pick up at ${m.storeName}, ${m.locationName}. You pay when you pick it up.`;
  return {
    subject:
      kind === 'accepted'
        ? `${m.storeName} accepted your order`
        : `Your order from ${m.storeName} is ready`,
    text: [
      `Hi ${firstName(m.guestName)},`,
      '',
      body,
      ...(m.link ? ['', `See your order: ${m.link}`] : []),
      '',
      `You get this e-mail because you added this address when you ordered. It is used for this order only and ` +
        `deleted ${GUEST_DATA_RETENTION_DAYS} days after you order.`,
    ].join('\n'),
  };
}

/** Find and claim the mails due in one organisation (one transaction): nothing is sent here. */
async function claimDue(deps: GuestMailDeps, orgId: string, now: Date): Promise<DueMail[]> {
  const since = new Date(now.getTime() - GUEST_MAIL_WINDOW_MS);
  return withTenant(deps.db, orgId, async (tx) => {
    const rows = await tx
      .select({
        o: onlineOrders,
        slug: storefronts.slug,
        storeName: storefronts.displayName,
        locationName: locations.name,
        timezone: locations.timezone,
      })
      .from(onlineOrders)
      .innerJoin(storefronts, eq(storefronts.id, onlineOrders.storefrontId))
      .innerJoin(locations, eq(locations.id, onlineOrders.locationId))
      .where(
        and(
          eq(onlineOrders.status, 'accepted'),
          isNotNull(onlineOrders.guestEmail),
          isNull(onlineOrders.anonymisedAt),
          gte(onlineOrders.decidedAt, since),
        ),
      )
      .orderBy(onlineOrders.decidedAt);
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.o.id);
    const done = new Set(
      (
        await tx
          .select({ id: onlineOrderMails.onlineOrderId, kind: onlineOrderMails.kind })
          .from(onlineOrderMails)
          .where(inArray(onlineOrderMails.onlineOrderId, ids))
      ).map((m) => `${m.id}|${m.kind}`),
    );
    // The POS orders (a Relay's order joins once it has synced): its number, and whether every ticket is done.
    const posIds = rows
      .map((r) => r.o.orderId ?? r.o.relayOrderId)
      .filter((id): id is string => !!id);
    const pos = new Map(
      posIds.length === 0
        ? []
        : (
            await tx
              .select({ id: orders.id, number: orders.orderNumber, status: orders.status })
              .from(orders)
              .where(inArray(orders.id, posIds))
          ).map((o) => [o.id, o]),
    );
    const tickets = new Map(
      posIds.length === 0
        ? []
        : (
            await tx
              .select({
                orderId: kitchenTickets.orderId,
                open: sql<number>`(count(*) filter (where ${kitchenTickets.status} <> 'done'))::int`,
                // One whose items were all cancelled has no time: nothing was made.
                made: sql<number>`count(${kitchenTickets.doneAt})::int`,
              })
              .from(kitchenTickets)
              .where(inArray(kitchenTickets.orderId, posIds))
              .groupBy(kitchenTickets.orderId)
          ).map((t) => [t.orderId, t]),
    );

    const due: DueMail[] = [];
    for (const r of rows) {
      const posId = r.o.orderId ?? r.o.relayOrderId;
      const order = posId ? pos.get(posId) : undefined;
      const t = posId ? tickets.get(posId) : undefined;
      const ready = !!order && order.status !== 'void' && !!t && t.made > 0 && t.open === 0;
      const kinds: GuestMailKind[] = ['accepted', ...(ready ? (['ready'] as const) : [])];
      for (const kind of kinds) {
        if (done.has(`${r.o.id}|${kind}`)) continue;
        const [claimed] = await tx
          .insert(onlineOrderMails)
          .values({ orgId, onlineOrderId: r.o.id, kind })
          .onConflictDoNothing()
          .returning({ id: onlineOrderMails.id });
        if (!claimed) continue; // another run took it
        const token = tokenOf(deps.statusKeys, r.o.id, r.o.statusTokenHash);
        const { subject, text } = guestMailText(kind, {
          guestName: r.o.guestName,
          storeName: r.storeName,
          locationName: r.locationName,
          orderNumber: order?.number ?? null,
          pickup: pickupLabel(r.o.pickupAt, r.timezone, now),
          link: token ? `${deps.storefrontUrl.replace(/\/$/, '')}/${r.slug}/orders/${token}` : null,
        });
        due.push({
          mailId: claimed.id,
          kind,
          onlineOrderId: r.o.id,
          to: r.o.guestEmail!,
          subject,
          text,
        });
      }
    }
    return due;
  });
}

/**
 * Send the mails due in one organisation. Never throws: a failure is logged (no address, no link) and recorded on the
 * mail's row, and the order is never touched.
 */
export async function mailGuests(
  deps: GuestMailDeps,
  orgId: string,
  now = new Date(),
): Promise<{ sent: number; failed: number }> {
  let due: DueMail[];
  try {
    due = await claimDue(deps, orgId, now);
  } catch (err) {
    deps.log?.warn({ err: (err as Error).message, orgId }, 'guest mail: could not look for mails');
    return { sent: 0, failed: 0 };
  }
  let sent = 0;
  let failed = 0;
  for (const m of due) {
    let error: string | null = null;
    try {
      await deps.mailer.send({
        to: m.to,
        subject: m.subject,
        text: m.text,
        idempotencyKey: `online-order-${m.onlineOrderId}-${m.kind}`,
      });
      sent += 1;
    } catch (err) {
      failed += 1;
      error = ((err as Error).message || 'failed').slice(0, 200);
      deps.log?.warn(
        { onlineOrderId: m.onlineOrderId, kind: m.kind, err: error },
        'guest mail not sent',
      );
    }
    try {
      await withTenant(deps.db, orgId, (tx) =>
        tx
          .update(onlineOrderMails)
          .set({ status: error ? 'failed' : 'sent', error, finishedAt: new Date() })
          .where(eq(onlineOrderMails.id, m.mailId)),
      );
    } catch (err) {
      deps.log?.warn({ err: (err as Error).message, mailId: m.mailId }, 'guest mail: not recorded');
    }
  }
  return { sent, failed };
}

/** The job: every organisation with an accepted online order that still lacks a mail. */
export async function mailGuestsEveryOrg(
  deps: GuestMailDeps,
  now = new Date(),
): Promise<{ sent: number; failed: number }> {
  const since = new Date(now.getTime() - GUEST_MAIL_WINDOW_MS);
  const targets = await deps.db.execute<{ org_id: string }>(
    sql`select org_id from online_guest_mail_targets(${since.toISOString()}::timestamptz)`,
  );
  const total = { sent: 0, failed: 0 };
  for (const { org_id } of targets.rows) {
    const r = await mailGuests(deps, org_id, now);
    total.sent += r.sent;
    total.failed += r.failed;
  }
  return total;
}

/**
 * Runs after a route's transaction commits (`kick`): one run at a time per process, in the background, never failing
 * the request. `idle()` waits for the runs started so far (tests).
 */
export class GuestMail {
  private chain: Promise<unknown> = Promise.resolve();
  constructor(private readonly deps: GuestMailDeps) {}

  kick(orgId: string): void {
    this.chain = this.chain.then(() => mailGuests(this.deps, orgId)).catch(() => undefined);
  }

  idle(): Promise<void> {
    return this.chain.then(() => undefined);
  }

  everyOrg(now?: Date) {
    return mailGuestsEveryOrg(this.deps, now);
  }
}
