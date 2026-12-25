import { z } from 'zod';
import { discountLabel, givenDiscountSchema, type GivenDiscount } from './discounts';
import { formatMinor } from './money';
import { ORDER_STATUSES } from './order-schemas';
import { METHOD_LABEL } from './payment-list';
import { paymentSchema } from './payments';
import { uuidSchema } from './schemas';

/*
 * One bill as HQ shows it in the order panel (design "Order detail side sheet"): its items, what was free, payments,
 * refunds, who did what and when. Parts a person's role does not include are null, so the panel can leave them out.
 */

const cents = z.number().int();

const compSchema = z.object({
  quantity: z.number().int(),
  reason: z.string(),
  at: z.string(),
  byName: z.string(),
  approvedByName: z.string().nullable(),
});

export const orderDetailLineSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  quantity: z.number().int(),
  modifiers: z.array(z.string()),
  seat: z.number().int().nullable(),
  course: z.string(),
  station: z.string().nullable(),
  note: z.string().nullable(),
  status: z.enum(['pending', 'sent', 'void']),
  unitPriceMinor: cents,
  /** Charged, before tax: free ones and voided lines count nothing. */
  netMinor: cents,
  refundedQuantity: z.number().int(),
  /** Given free, with the reason and who gave it. */
  comps: z.array(compSchema),
  /** The item's own discount as it was given, and what it and its share of the bill's took off. */
  discount: givenDiscountSchema.nullable(),
  discountMinor: cents,
  void: z
    .object({
      reason: z.string().nullable(),
      byName: z.string().nullable(),
      approvedByName: z.string().nullable(),
    })
    .nullable(),
});
export type OrderDetailLine = z.infer<typeof orderDetailLineSchema>;

export const TIMELINE_KINDS = [
  'online',
  'opened',
  'sent',
  'ready',
  'void',
  'comp',
  'discount',
  'refused',
  'payment',
  'refund',
  'closed',
  'cancelled',
  'waiting',
] as const;
export const timelineEventSchema = z.object({
  kind: z.enum(TIMELINE_KINDS),
  /** Null: not something that happened, but what the bill waits for now. */
  at: z.string().nullable(),
  title: z.string(),
  detail: z.string().nullable(),
});
export type TimelineEvent = z.infer<typeof timelineEventSchema>;

export const orderDetailsSchema = z.object({
  id: uuidSchema,
  orderNumber: z.number().int(),
  locationName: z.string(),
  timezone: z.string(),
  tradingDay: z.string(),
  type: z.string(),
  tableName: z.string().nullable(),
  covers: z.number().int(),
  status: z.enum(ORDER_STATUSES),
  note: z.string().nullable(),
  openedByName: z.string().nullable(),
  openedAt: z.string(),
  closedAt: z.string().nullable(),
  lines: z.array(orderDetailLineSchema),
  /** At menu prices: before discounts and tax. */
  subtotalMinor: cents,
  /** What came off, item by item and for the whole bill. */
  discounts: z.array(
    z.object({ label: z.string(), item: z.string().nullable(), amountMinor: cents }),
  ),
  taxMinor: cents,
  totalMinor: cents,
  /** Menu price, before tax, of what was given free: in no total. */
  freeMinor: cents,
  /** Null without `payments:take` or `reports:read`. */
  money: z
    .object({
      payments: z.array(paymentSchema),
      refunds: z.array(paymentSchema),
      paidMinor: cents,
      tipsMinor: cents,
      refundedMinor: cents,
      balanceMinor: cents,
    })
    .nullable(),
  /** Everyone named on the bill and what they did; without the money part, not who took or gave back money. */
  staff: z.array(z.object({ name: z.string(), did: z.array(z.string()) })),
  /** Oldest first. */
  timeline: z.array(timelineEventSchema),
  /** The guest of an online order; null for other orders and without `pos:use`. */
  guest: z
    .object({ name: z.string(), phone: z.string().nullable(), pickupAt: z.string() })
    .nullable(),
  /** What it posted to the books; null without `finance:view`. */
  journal: z
    .array(
      z.object({
        id: uuidSchema,
        ref: z.string().nullable(),
        label: z.string(),
        entryDate: z.string(),
        amountMinor: cents,
      }),
    )
    .nullable(),
});
export type OrderDetails = z.infer<typeof orderDetailsSchema>;

/** What the timeline and the staff list are made of. */
export interface OrderStory {
  status: OrderDetails['status'];
  openedAt: string;
  openedByName: string | null;
  closedAt: string | null;
  lines: readonly (OrderDetailLine & {
    ticketId: string | null;
    sentAt: string | null;
    voidedAt: string | null;
  })[];
  /** The whole bill's discount. */
  discount: GivenDiscount | null;
  tickets: readonly {
    id: string;
    station: string | null;
    sentAt: string;
    doneAt: string | null;
  }[];
  money: OrderDetails['money'];
  /** An online order: when the guest placed it, who accepted it. */
  online: { placedAt: string; acceptedAt: string | null; acceptedByName: string | null } | null;
  /** Manager PINs given offline that were refused (`orders:void`). */
  refused: readonly { at: string; what: string; staffName: string; managerName: string }[];
}

const join = (...parts: (string | null | undefined | false)[]) =>
  parts.filter(Boolean).join(' · ') || null;
const approved = (name: string | null) => (name ? `approved by ${name}` : null);

/** Everything that happened to a bill, oldest first; an open one ends with what it waits for. */
export function orderTimeline(o: OrderStory): TimelineEvent[] {
  const events: (TimelineEvent & { at: string })[] = [];
  if (o.online) {
    events.push({
      kind: 'online',
      at: o.online.placedAt,
      title: 'Ordered online',
      detail: 'By the guest, to pay at pickup',
    });
  }
  events.push({
    kind: 'opened',
    at: o.openedAt,
    title: o.online ? 'Accepted' : 'Order opened',
    detail: o.online?.acceptedByName ?? o.openedByName,
  });

  // One send can make a ticket per station: they are one event.
  const sends = new Map<string, OrderStory['tickets'][number][]>();
  for (const t of o.tickets) sends.set(t.sentAt, [...(sends.get(t.sentAt) ?? []), t]);
  for (const [at, tickets] of sends)
    events.push({
      kind: 'sent',
      at,
      title: 'Sent to kitchen',
      detail: join(
        ...tickets.map((t) => {
          const items = o.lines.filter((l) => l.ticketId === t.id);
          const list = items.map((l) => `${l.quantity}× ${l.name}`).join(', ');
          return t.station ? `${t.station}: ${list}` : list;
        }),
      ),
    });
  for (const t of o.tickets)
    if (t.doneAt)
      events.push({
        kind: 'ready',
        at: t.doneAt,
        title: t.station ? `${t.station} ready` : 'Ready',
        detail: null,
      });

  for (const l of o.lines) {
    if (l.void && l.voidedAt)
      events.push({
        kind: 'void',
        at: l.voidedAt,
        title: 'Item voided',
        detail: join(
          `${l.quantity}× ${l.name}`,
          l.void.reason,
          l.void.byName,
          approved(l.void.approvedByName),
        ),
      });
    for (const c of l.comps)
      events.push({
        kind: 'comp',
        at: c.at,
        title: 'Given free',
        detail: join(`${c.quantity}× ${l.name}`, c.reason, c.byName, approved(c.approvedByName)),
      });
  }
  const discounted = (d: GivenDiscount, on: string) =>
    events.push({
      kind: 'discount',
      at: d.at,
      title: 'Discount given',
      detail: join(
        `${discountLabel(d)} on ${on}`,
        d.reason,
        d.byName,
        approved(d.approvedByName),
        d.afterBill && 'after the bill was asked for',
      ),
    });
  for (const l of o.lines)
    if (l.discount && !l.void) discounted(l.discount, `${l.quantity}× ${l.name}`);
  if (o.discount) discounted(o.discount, 'the whole bill');
  for (const r of o.refused)
    events.push({
      kind: 'refused',
      at: r.at,
      title: 'PIN refused',
      detail: join(r.what, `asked by ${r.staffName}`, `PIN given for ${r.managerName}`),
    });
  for (const p of o.money?.payments ?? [])
    events.push({
      kind: 'payment',
      at: p.createdAt,
      title: `Paid ${formatMinor(p.amountMinor + p.tipMinor)}`,
      detail: join(
        METHOD_LABEL[p.method],
        p.tipMinor > 0 && `${formatMinor(p.tipMinor)} tip`,
        p.label,
        p.takenByName,
      ),
    });
  for (const p of o.money?.refunds ?? [])
    events.push({
      kind: 'refund',
      at: p.createdAt,
      title: `Refunded ${formatMinor(p.amountMinor + p.tipMinor)}`,
      detail: join(METHOD_LABEL[p.method], p.reason, p.takenByName, approved(p.approvedByName)),
    });
  if (o.closedAt)
    events.push(
      o.status === 'void'
        ? { kind: 'cancelled', at: o.closedAt, title: 'Order cancelled', detail: null }
        : { kind: 'closed', at: o.closedAt, title: 'Bill closed', detail: null },
    );

  // The same instant keeps the order they were added in: opened before sent, paid before closed.
  events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  if (o.status !== 'open') return events;
  const unsent = o.lines.filter((l) => l.status === 'pending').length;
  return [
    ...events,
    {
      kind: 'waiting',
      at: null,
      title: unsent > 0 ? 'Not sent yet' : 'Awaiting payment',
      detail: unsent > 0 ? `${unsent} ${unsent === 1 ? 'item' : 'items'} on the tablet only` : null,
    },
  ];
}

/** Everyone named on the bill, in the order they first appear, with what they did. */
export function orderStaff(o: OrderStory): OrderDetails['staff'] {
  const did = new Map<string, Set<string>>();
  const add = (name: string | null | undefined, what: string) => {
    if (!name) return;
    did.set(name, (did.get(name) ?? new Set()).add(what));
  };
  add(o.openedByName, o.online ? 'Accepted the order' : 'Opened the order');
  for (const l of o.lines) {
    add(l.void?.byName, 'Voided items');
    add(l.void?.approvedByName, 'Approved a void');
    for (const c of l.comps) {
      add(c.byName, 'Gave items free');
      add(c.approvedByName, 'Approved free items');
    }
  }
  for (const d of [...o.lines.map((l) => (l.void ? null : l.discount)), o.discount]) {
    add(d?.byName, 'Gave a discount');
    add(d?.approvedByName, 'Approved a discount');
  }
  for (const p of o.money?.payments ?? []) add(p.takenByName, 'Took payment');
  for (const p of o.money?.refunds ?? []) {
    add(p.takenByName, 'Refunded');
    add(p.approvedByName, 'Approved a refund');
  }
  return [...did].map(([name, what]) => ({ name, did: [...what] }));
}
