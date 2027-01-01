import {
  BUMP_WAIT_HOURS,
  KITCHEN_LATE_MINUTES,
  kitchenStateOf,
  openAskOf,
  type CantMake,
  type HqKitchenCommand,
  type HqKitchenStep,
  type KitchenAlertBill,
  type KitchenAsk,
  type KitchenState,
  type KitchenStep,
  type LineKitchen,
  type StationNumbers,
} from '@tably/domain';
import { conflict } from './errors';
import type { LineRecord, OrderRecord } from './orders';

/**
 * Kitchen and waiter (docs/phase-10-plan.md, part 4): the rules the cloud and the Relay share. Everything here changes only
 * `kitchen` of a line, and the ticket by what its lines say; the bill, its version and the books are not touched.
 */

/** What these rules read of a line. */
export type KitchenLineRecord = Pick<
  LineRecord,
  'id' | 'status' | 'ticketId' | 'sentAt' | 'kitchen'
>;
export interface TicketTimes {
  status: 'new' | 'done';
  doneAt: string | null;
}
/** The lines that changed, by id. */
export type KitchenChanges = Map<string, LineKitchen>;

const NOTHING: LineKitchen = {
  preparingAt: null,
  readyAt: null,
  servedAt: null,
  servedByName: null,
  ask: null,
};
export const kitchenOf = (line: { kitchen?: LineKitchen | null | undefined }): LineKitchen =>
  line.kitchen ?? NOTHING;

/** When the kitchen or a waiter last said something about an item (ms); 0 = nothing yet. */
export const latestKitchenTime = (k: LineKitchen | null | undefined): number =>
  Math.max(
    0,
    ...[k?.preparingAt, k?.readyAt, k?.servedAt, k?.ask?.at, k?.ask?.answeredAt].map((t) =>
      t ? Date.parse(t) : 0,
    ),
  );

/** Nobody waits for it any more: cancelled, or paid and its money given back because the kitchen could not make it. */
export const isOff = (line: Pick<KitchenLineRecord, 'status' | 'kitchen'>): boolean =>
  line.status === 'void' || line.kitchen?.ask?.status === 'refunded';

/** A request without its last answer, as a new one starts or the same one is copied to a cut line. */
const answered = (
  k: LineKitchen,
  status: KitchenAsk['status'],
  by: string,
  at: string,
): LineKitchen => ({
  ...k,
  ask: k.ask && { ...k.ask, status, answeredAt: at, answeredByName: by },
});

/** What a ticket with these changes looks like. */
export const withKitchen = <L extends { id: string; kitchen?: LineKitchen | null | undefined }>(
  lines: readonly L[],
  changes: ReadonlyMap<string, LineKitchen>,
): L[] => lines.map((l) => (changes.has(l.id) ? { ...l, kitchen: changes.get(l.id)! } : l));

/**
 * A ticket is done when nothing on it is left to make. Its time is when the last item became ready; without any it has
 * none, so it counts in no average.
 */
export function settleTicket(
  lines: readonly Pick<KitchenLineRecord, 'status' | 'kitchen'>[],
): TicketTimes {
  if (lines.some((l) => !isOff(l) && !kitchenOf(l).readyAt)) return { status: 'new', doneAt: null };
  const times = lines.flatMap((l) => kitchenOf(l).readyAt ?? []).sort();
  return { status: 'done', doneAt: times.at(-1) ?? null };
}

// ─── the kitchen screen ─────────────────────────────────────────────────────

const checkInKitchen = (line: Pick<KitchenLineRecord, 'status' | 'kitchen'>) => {
  if (line.status !== 'sent' || isOff(line))
    throw conflict('LINE_VOID', 'This item was cancelled: there is nothing to make');
};

/**
 * One tap on an item, or its undo. Null: another screen was first, and nothing changes. An item the waiter served is out
 * of the kitchen's hands.
 */
export function stepItem(
  line: KitchenLineRecord,
  step: KitchenStep,
  now: string,
): LineKitchen | null {
  checkInKitchen(line);
  const k = kitchenOf(line);
  if (kitchenStateOf(line).state !== step.from) return null;
  if (openAskOf(line))
    throw conflict(
      'ASK_OPEN',
      'The waiter was told that this cannot be made. Take that back first.',
    );
  const undo = step.from === 'ready' || step.to === 'sent';
  if (!undo) return step.to === 'ready' ? { ...k, readyAt: now } : { ...k, preparingAt: now };
  return step.from === 'ready' ? { ...k, readyAt: null } : { ...k, preparingAt: null };
}

/** A bump by a screen from before the three lanes: everything left is ready, but for what the waiter still has to answer. */
export function bumpItems(lines: readonly KitchenLineRecord[], now: string): KitchenChanges {
  return new Map(
    lines
      .filter((l) => !isOff(l) && !kitchenOf(l).readyAt && !openAskOf(l))
      .map((l) => [l.id, { ...kitchenOf(l), readyAt: now }]),
  );
}

/** A ticket, and whether the kitchen took it off its screen. The bump says nothing about the food: "done" does. */
export interface KitchenTicketTimes extends TicketTimes {
  bumpedAt: string | null;
}

/** Food is on the kitchen's table and somebody still has to fetch it, for a day at most. */
const waitsToBeFetched = (
  ticket: TicketTimes,
  order: { status: string },
  lines: readonly Pick<KitchenLineRecord, 'status' | 'kitchen'>[],
  now: Date,
): boolean =>
  ticket.status === 'done' &&
  ticket.doneAt !== null &&
  now.getTime() - Date.parse(ticket.doneAt) < BUMP_WAIT_HOURS * 3_600_000 &&
  order.status !== 'void' &&
  lines.some((l) => !isOff(l) && kitchenStateOf(l).state === 'ready');

/**
 * Everything is ready and nobody bumped it: it stays on the kitchen screen. It leaves by itself when all of it was served,
 * voided or its bill cancelled; nothing is written for that, so a waiter's "not served after all" brings it back.
 */
export const waitsForBump = (
  ticket: KitchenTicketTimes,
  ...rest: [
    order: { status: string },
    lines: readonly Pick<KitchenLineRecord, 'status' | 'kitchen'>[],
    now: Date,
  ]
): boolean => ticket.bumpedAt === null && waitsToBeFetched(ticket, ...rest);

/** Recall clears the bump and nothing else. A ticket that was served completely is not brought back. */
export const canRecall = (
  ticket: KitchenTicketTimes,
  ...rest: [
    order: { status: string },
    lines: readonly Pick<KitchenLineRecord, 'status' | 'kitchen'>[],
    now: Date,
  ]
): boolean => ticket.bumpedAt !== null && waitsToBeFetched(ticket, ...rest);

/** "Bump ticket", on the kitchen screen and in HQ: what is not finished stays. */
export function checkReady(ticket: { status: string }): void {
  if (ticket.status !== 'done')
    throw conflict('NOT_READY', 'Something on this ticket is not ready yet');
}

/** The bump of a ticket a Relay sent. An older one has no word for it: there a ticket that is done is off the screen. */
export const bumpedAtOf = (
  ticket: TicketTimes & { bumpedAt?: string | null | undefined },
): string | null =>
  ticket.status === 'new' ? null : ticket.bumpedAt === undefined ? ticket.doneAt : ticket.bumpedAt;

/** Items of a ticket bumped by a Relay that knows no states, or bumped before they existed. */
export function fillBumped(
  lines: readonly KitchenLineRecord[],
  ticket: TicketTimes,
): KitchenChanges {
  if (ticket.status === 'new')
    return new Map(
      lines
        .filter((l) => !isOff(l) && kitchenOf(l).readyAt)
        .map((l) => [l.id, { ...kitchenOf(l), readyAt: null, servedAt: null, servedByName: null }]),
    );
  return bumpItems(lines, ticket.doneAt!);
}

// ─── "Can't make this" ──────────────────────────────────────────────────────

/** The kitchen asks. Null: this request is known already, answered or not. */
export function askItem(
  line: KitchenLineRecord,
  ask: Pick<CantMake, 'id' | 'reason'>,
  byName: string,
  now: string,
): LineKitchen | null {
  const k = kitchenOf(line);
  if (k.ask?.id === ask.id) return null;
  checkInKitchen(line);
  if (openAskOf(line)) throw conflict('ASK_OPEN', 'The waiter was already told about this item');
  if (k.readyAt) throw conflict('ITEM_READY', 'This item is marked ready. Undo that first.');
  return {
    ...k,
    ask: {
      id: ask.id,
      reason: ask.reason,
      at: now,
      byName,
      status: 'open',
      answeredAt: null,
      answeredByName: null,
    },
  };
}

const ANSWER: Record<Exclude<KitchenAsk['status'], 'open'>, string> = {
  kept: 'said to keep it',
  voided: 'took it off the bill',
  refunded: 'gave its money back',
  withdrawn: 'took the request back: it can be made',
};
const gone = (ask: KitchenAsk | null) =>
  conflict(
    'ASK_ANSWERED',
    ask && ask.status !== 'open'
      ? `${ask.answeredByName ?? 'Somebody'} ${ANSWER[ask.status]}`
      : 'The kitchen no longer asks about this item',
  );

/** An answer to a request. Null: the same answer was given already. Another one was first: 409. */
function answer(
  line: KitchenLineRecord,
  askId: string,
  status: 'kept' | 'withdrawn' | 'voided',
  by: string,
  now: string,
): LineKitchen | null {
  const k = kitchenOf(line);
  if (k.ask?.id !== askId) throw gone(null);
  if (k.ask.status === status) return null;
  if (k.ask.status !== 'open') throw gone(k.ask);
  return answered(k, status, by, now);
}

/** The kitchen can make it after all. */
export const withdrawAsk = (line: KitchenLineRecord, askId: string, byName: string, now: string) =>
  answer(line, askId, 'withdrawn', byName, now);
/** "Keep it": the item stays, and so does the wish for it. */
export const keepItem = (line: KitchenLineRecord, askId: string, by: string, now: string) =>
  answer(line, askId, 'kept', by, now);

/**
 * "Take it off the bill" with the kitchen's word instead of a manager's PIN: for this item, and while the request is open.
 * Null: it was taken off for this very request already.
 */
export function askForVoid(line: KitchenLineRecord, askId: string): KitchenAsk | null {
  const { ask } = kitchenOf(line);
  if (ask?.id !== askId) throw gone(null);
  if (ask.status === 'voided') return null;
  if (ask.status !== 'open' || line.status !== 'sent') throw gone(ask);
  return ask;
}

/** A voided line answers an open request, whoever voided it and why. */
export const voidedKitchen = (
  line: { kitchen?: LineKitchen | null | undefined },
  by: string,
  now: string,
): LineKitchen | null =>
  line.kitchen
    ? openAskOf(line)
      ? answered(line.kitchen, 'voided', by, now)
      : line.kitchen
    : null;

/** Items of a paid bill whose money was given back in full: the kitchen has them no longer to make. */
export function refundedAsks(
  lines: readonly (KitchenLineRecord & { quantity: number })[],
  refunded: ReadonlyMap<string, number>,
  by: string,
  now: string,
): KitchenChanges {
  return new Map(
    lines
      .filter((l) => openAskOf(l) && (refunded.get(l.id) ?? 0) >= l.quantity)
      .map((l) => [l.id, answered(kitchenOf(l), 'refunded', by, now)]),
  );
}

// ─── served ─────────────────────────────────────────────────────────────────

/** Items brought to the table, or not after all. What is so already is left out; an item that is not ready is refused. */
export function serveItems(
  lines: readonly KitchenLineRecord[],
  input: { served: boolean; lineIds?: readonly string[] | undefined },
  by: string,
  now: string,
): KitchenChanges {
  const named = input.lineIds && new Set(input.lineIds);
  const here = lines.filter((l) => l.status === 'sent' && !isOff(l) && (!named || named.has(l.id)));
  const state = (l: KitchenLineRecord): KitchenState => kitchenStateOf(l).state;
  if (!input.served)
    return new Map(
      here
        .filter((l) => state(l) === 'served')
        .map((l) => [l.id, { ...kitchenOf(l), servedAt: null, servedByName: null }]),
    );
  if (named && here.some((l) => state(l) === 'sent' || state(l) === 'preparing'))
    throw conflict('NOT_READY', 'The kitchen is not done with this item');
  return new Map(
    here
      .filter((l) => state(l) === 'ready')
      .map((l) => [l.id, { ...kitchenOf(l), servedAt: now, servedByName: by }]),
  );
}

// ─── a whole ticket, and HQ's kitchen pages ─────────────────────────────────

type MoveStep = Extract<HqKitchenStep, { from: unknown }>;

/** Like `stepItem`, and from sent straight to ready: undone, such an item is sent again. */
function moveItem(
  line: KitchenLineRecord,
  { from, to }: Omit<MoveStep, 'lineId'>,
  now: string,
): LineKitchen | null {
  if (from !== 'sent' || to !== 'ready') return stepItem(line, { from, to }, now);
  return stepItem(line, { from, to: 'preparing' }, now) && { ...kitchenOf(line), readyAt: now };
}

/** What one button does to several items of a ticket, all of them or none. An item that is no longer as it was shown stays as it is. */
function eachItem<S extends { lineId: string }>(
  lines: readonly KitchenLineRecord[],
  steps: readonly S[],
  change: (line: KitchenLineRecord, step: S) => LineKitchen | null,
): KitchenChanges {
  const changes: KitchenChanges = new Map();
  for (const step of steps) {
    const line = lines.find((l) => l.id === step.lineId);
    if (!line) throw conflict('ITEM_MOVED', 'This item moved to another ticket');
    const next = change(line, step);
    if (next) changes.set(line.id, next);
  }
  return changes;
}

/** "Start cooking" and "Finish cooking". */
export const stepItems = (
  lines: readonly KitchenLineRecord[],
  steps: readonly MoveStep[],
  now: string,
): KitchenChanges => eachItem(lines, steps, (line, step) => moveItem(line, step, now));

/** What a tap in HQ does to one ticket's items, in the cloud and on the Relay. A bump and a recall are about the ticket. */
export function hqItems(
  command: { action: Exclude<HqKitchenCommand['action'], 'recall' | 'bump'> } & Pick<
    HqKitchenCommand,
    'steps'
  >,
  lines: readonly KitchenLineRecord[],
  by: string,
  now: string,
): KitchenChanges {
  if (command.action === 'served') return serveItems(lines, { served: true }, by, now);
  return eachItem(lines, command.steps ?? [], (line, step) => {
    if ('ask' in step) return askItem(line, step.ask, by, now);
    if ('withdraw' in step) return withdrawAsk(line, step.withdraw, by, now);
    return moveItem(line, step, now);
  });
}

// ─── what the till is told ──────────────────────────────────────────────────

/** A bill as the alerts read it. */
export type AlertOrder = Pick<
  OrderRecord,
  'id' | 'orderNumber' | 'type' | 'status' | 'tableId' | 'closedAt' | 'serverMembershipId'
> & {
  tableName: string | null;
  online: boolean;
  lines: readonly (KitchenLineRecord & Pick<LineRecord, 'name' | 'quantity'>)[];
};

/** Whether food ready at this time still waits to be served. A paid bill's food was eaten, unless it was paid first. */
export const stillWaits = (
  order: { status: string; closedAt: string | null },
  readyAt: string,
): boolean =>
  order.status === 'open' ||
  (order.status === 'paid' && order.closedAt !== null && readyAt > order.closedAt);

/** The bills with food nobody served yet, or a question of the kitchen. Oldest first. */
export function kitchenAlertsOf(orders: readonly AlertOrder[]): KitchenAlertBill[] {
  const bills = orders.flatMap((o): KitchenAlertBill[] => {
    if (o.status === 'void') return [];
    const lines = o.lines.filter((l) => l.status === 'sent' && !isOff(l));
    const ready = lines.flatMap((l) => {
      const { state, at } = kitchenStateOf(l);
      if (state !== 'ready') return [];
      if (!stillWaits(o, at!)) return [];
      return [{ lineId: l.id, name: l.name, quantity: l.quantity, readyAt: at! }];
    });
    const asks = lines.flatMap((l) => {
      const ask = openAskOf(l);
      return ask ? [{ lineId: l.id, name: l.name, quantity: l.quantity, ask }] : [];
    });
    if (ready.length + asks.length === 0) return [];
    return [
      {
        orderId: o.id,
        orderNumber: o.orderNumber,
        status: o.status,
        tableId: o.tableId,
        tableName: o.tableName,
        orderType: o.type,
        online: o.online,
        serverMembershipId: o.serverMembershipId ?? null,
        ready: ready.sort((a, b) => a.readyAt.localeCompare(b.readyAt)),
        asks: asks.sort((a, b) => a.ask.at.localeCompare(b.ask.at)),
      },
    ];
  });
  const since = (b: KitchenAlertBill) =>
    [...b.ready.map((r) => r.readyAt), ...b.asks.map((a) => a.ask.at)].sort()[0]!;
  return bills.sort((a, b) => since(a).localeCompare(since(b)) || a.orderNumber - b.orderNumber);
}

/** A ticket as the start page counts it. */
export interface CountedTicket extends TicketTimes {
  /** Left out: taken as bumped. */
  bumpedAt?: string | null;
  stationId: string | null;
  sentAt: string;
  order: { status: string; tradingDay: string };
  lines: readonly KitchenLineRecord[];
}

/** The start page's cards: every station, and tickets without one. `day` is the current trading day. */
export function stationNumbers(
  stations: readonly { id: string }[],
  tickets: readonly CountedTicket[],
  day: string,
  now: Date,
): StationNumbers[] {
  const known = new Set(stations.map((s) => s.id));
  const onScreen = (t: CountedTicket) => waitsToBeFetched(t, t.order, t.lines, now);
  return [...stations.map((s) => s.id), null].map((stationId) => {
    const out = { stationId, new: 0, preparing: 0, ready: 0, urgent: 0, older: 0 };
    for (const t of tickets) {
      // A station that was removed: its tickets are found with the ones that never had any.
      const station = t.stationId && known.has(t.stationId) ? t.stationId : null;
      if (station !== stationId || t.order.status === 'void') continue;
      const lines = t.lines.filter((l) => !isOff(l));
      if (t.order.tradingDay !== day) {
        // Left on the screen: to make, or finished and never bumped.
        if (t.status === 'new' || (t.bumpedAt === null && onScreen(t))) out.older += 1;
        continue;
      }
      if (t.status === 'done') {
        if (t.order.status === 'open' && lines.some((l) => kitchenStateOf(l).state === 'ready'))
          out.ready += 1;
        continue;
      }
      if (lines.some((l) => kitchenStateOf(l).state !== 'sent')) out.preparing += 1;
      else out.new += 1;
      if (now.getTime() - Date.parse(t.sentAt) >= KITCHEN_LATE_MINUTES * 60_000) out.urgent += 1;
    }
    return out;
  });
}
