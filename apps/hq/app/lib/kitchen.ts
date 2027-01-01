import {
  KITCHEN_LATE_MINUTES,
  KITCHEN_WARN_MINUTES,
  kitchenStateOf,
  openAskOf,
  SERVE_LATE_MINUTES,
  SERVE_WARN_MINUTES,
  type HqKitchenAsked,
  type HqKitchenBoard,
  type TicketStep,
  type KitchenLine,
  type KitchenTicket,
  ORDER_TYPE_LABEL,
} from '@tably/domain';
import type { Clock } from './clock';

/*
 * HQ's kitchen pages (docs/design/kitchen). All three read the same tickets with the rules below, so a number on one page
 * is the number of cards on another.
 */

export const COLUMNS = ['new', 'preparing', 'ready'] as const;
export type Column = (typeof COLUMNS)[number];
export type Tone = 'none' | 'warning' | 'danger';
/** `none`: tickets without a station. */
export type StationFilter = 'all' | 'none' | (string & {});

export interface BoardTicket extends KitchenTicket {
  column: Column;
  /** From an earlier trading day: nobody waits for it, so it is in none of today's numbers. */
  older: boolean;
  stationName: string;
}

/** Cancelled, or given back after it was paid: nothing to make or to serve. */
export const isOff = (l: KitchenLine): boolean =>
  l.status === 'void' || l.kitchen?.ask?.status === 'refunded';

/** As the kitchen screen counts them: one item that is started makes the ticket "preparing". */
function columnOf(t: KitchenTicket): Column {
  if (t.status === 'done') return 'ready';
  return t.lines.some((l) => !isOff(l) && kitchenStateOf(l).state !== 'sent') ? 'preparing' : 'new';
}

type Stations = Pick<HqKitchenBoard, 'stations' | 'olderTicketIds'>;

/** Every card of the board and the stations: open tickets, the oldest first, then what waits to be served, the longest wait first. */
export const ticketsOf = (
  board: Stations & Pick<HqKitchenBoard, 'tickets' | 'readyTickets'>,
): BoardTicket[] => cardsOf(board, [...board.tickets, ...board.readyTickets]);

/** The cards of the kitchen display: what the kitchen screen shows, the oldest first, until somebody bumps it. */
export const displayTicketsOf = (
  board: Stations & Pick<HqKitchenBoard, 'tickets' | 'toBump'>,
): BoardTicket[] =>
  cardsOf(
    board,
    [...board.tickets, ...board.toBump].sort((a, b) => Date.parse(a.sentAt) - Date.parse(b.sentAt)),
  );

function cardsOf(board: Stations, tickets: readonly KitchenTicket[]): BoardTicket[] {
  const names = new Map(board.stations.map((s) => [s.id, s.name]));
  const older = new Set(board.olderTicketIds);
  return tickets.map((t) => {
    // A station that was removed: its tickets are found with the ones that never had any.
    const stationName = t.stationId ? names.get(t.stationId) : undefined;
    return {
      ...t,
      stationId: stationName === undefined ? null : t.stationId,
      stationName: stationName ?? 'No station',
      column: columnOf(t),
      older: older.has(t.id),
    };
  });
}

export const atStation = (
  tickets: readonly BoardTicket[],
  station: StationFilter,
): BoardTicket[] =>
  station === 'all'
    ? [...tickets]
    : tickets.filter((t) => t.stationId === (station === 'none' ? null : station));

export interface StationChip {
  value: StationFilter;
  label: string;
  /** The cards somebody sees who opens it. */
  count: number;
}

export function stationChips(
  stations: readonly { id: string; name: string }[],
  tickets: readonly BoardTicket[],
  open: StationFilter,
): StationChip[] {
  const chip = (value: StationFilter, label: string): StationChip => ({
    value,
    label,
    count: atStation(tickets, value).length,
  });
  const none = chip('none', 'No station');
  return [
    chip('all', 'All stations'),
    ...stations.map((s) => chip(s.id, s.name)),
    ...(none.count > 0 || open === 'none' ? [none] : []),
  ];
}

/** The station the address names; a link to one that is gone shows them all. */
export function stationIn(
  params: URLSearchParams,
  stations: readonly { id: string }[],
): StationFilter {
  const wanted = params.get('station');
  return wanted === 'none' || stations.some((s) => s.id === wanted) ? wanted! : 'all';
}

// ─── how long ───────────────────────────────────────────────────────────────

/** Seconds a ticket waits: for the kitchen, or, when it is ready, for somebody to serve it. */
export function waited(t: BoardTicket, now: number): number {
  const since = t.column === 'ready' ? (t.doneAt ?? t.sentAt) : t.sentAt;
  return Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
}

const toneAt = (seconds: number, warn: number, late: number): Tone =>
  seconds >= late * 60 ? 'danger' : seconds >= warn * 60 ? 'warning' : 'none';

export function toneOf(t: BoardTicket, now: number): Tone {
  if (t.older) return 'danger';
  return t.column === 'ready'
    ? toneAt(waited(t, now), SERVE_WARN_MINUTES, SERVE_LATE_MINUTES)
    : toneAt(waited(t, now), KITCHEN_WARN_MINUTES, KITCHEN_LATE_MINUTES);
}

/** On the kitchen display a finished ticket keeps the time it took, as on the kitchen screen. */
export const cooked = (t: BoardTicket, now: number): number =>
  Math.max(0, Math.floor(((t.doneAt ? Date.parse(t.doneAt) : now) - Date.parse(t.sentAt)) / 1000));
export const cookedTone = (t: BoardTicket, now: number): Tone =>
  t.older ? 'danger' : toneAt(cooked(t, now), KITCHEN_WARN_MINUTES, KITCHEN_LATE_MINUTES);

/** Too long in the kitchen, of today: "over 15 min". */
export const isUrgent = (t: BoardTicket, now: number): boolean =>
  !t.older && t.column !== 'ready' && toneOf(t, now) === 'danger';

/** "7:45", "75:03": minutes and seconds. */
export function stopwatch(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export const minutes = (seconds: number): string =>
  seconds < 60 ? '<1 min' : `${Math.floor(seconds / 60)} min`;

// ─── what it says on a card ─────────────────────────────────────────────────

/** "Table 4", "Table T1"; a table that has a name of its own keeps it: "Bar 2". */
export const tableLabel = (name: string): string =>
  /^[a-z]{0,2}-?\d+[a-z]?$/i.test(name.trim()) ? `Table ${name.trim()}` : name.trim();

/** Marco Rossi = "Marco R." */
export function shortName(name: string | null): string | null {
  const [first, ...rest] = (name ?? '').trim().split(/\s+/);
  if (!first) return null;
  const last = rest.at(-1);
  return last ? `${first} ${last[0]!.toUpperCase()}.` : first;
}

/** "Dine-in · Table 4", "Takeaway", "Delivery · Lucia", "Online · Pickup 7:05 PM" */
export function whereOf(t: KitchenTicket, clock: Clock): string {
  if (t.online) return `Online · Pickup ${clock.time(t.online.pickupAt)}`;
  if (t.orderType !== 'dine_in')
    return [ORDER_TYPE_LABEL[t.orderType], t.deliveryName].filter(Boolean).join(' · ');
  return t.tableName ? `Dine-in · ${tableLabel(t.tableName)}` : 'Dine-in';
}

/** Who to ask about it: the guest of an online order, else the waiter. */
export const personOf = (t: KitchenTicket): string | null =>
  t.online ? t.online.guestName : shortName(t.serverName);

/** In a sentence: "Table 5", "Takeaway", "Delivery", "Online" */
export const shortWhere = (t: KitchenTicket): string =>
  t.online
    ? 'Online'
    : t.tableName
      ? tableLabel(t.tableName)
      : t.orderType === 'dine_in'
        ? 'Dine-in'
        : ORDER_TYPE_LABEL[t.orderType];

/** A note about an allergy must not be missed. */
export const isAlert = (note: string): boolean => /allerg|coeliac|celiac|anaphyla/i.test(note);

const itemsOf = (t: KitchenTicket): string =>
  t.lines
    .filter((l) => !isOff(l))
    .map((l) => `${l.quantity}× ${l.name}`)
    .join(', ');

// ─── the buttons ────────────────────────────────────────────────────────────

/** What is left to make; an item the waiter still has to answer about waits. */
export const leftToMake = (t: Pick<KitchenTicket, 'lines'>): KitchenLine[] =>
  t.lines.filter((l) => !isOff(l) && !l.kitchen?.readyAt && !openAskOf(l));

export const waitsForWaiter = (t: Pick<KitchenTicket, 'lines'>): boolean =>
  t.lines.some((l) => !isOff(l) && openAskOf(l));

/** "Start cooking" and "Mark ready": each item's step, from what the card shows. */
export function stepsOf(t: BoardTicket): TicketStep[] {
  return leftToMake(t).flatMap((l): TicketStep[] => {
    const { state } = kitchenStateOf(l);
    if (t.column === 'new') return [{ lineId: l.id, from: 'sent', to: 'preparing' }];
    return state === 'sent' || state === 'preparing'
      ? [{ lineId: l.id, from: state, to: 'ready' }]
      : [];
  });
}

/** Why nothing can be tapped here; null when it can. */
export function closedBecause(
  board: Pick<HqKitchenBoard, 'link' | 'relayTooOld' | 'location'>,
): string | null {
  const at = `The Relay at ${board.location.name}`;
  if (board.link === 'relay_offline')
    return `${at} cannot be reached. This is what it sent last; you can change tickets here again once it is back.`;
  if (board.link === 'relay' && board.relayTooOld)
    return `${at} is too old to take changes from HQ, so this page only shows its tickets. Use the kitchen screen until it is updated.`;
  return null;
}

/** How long the page says that the Relay did not do something. */
const SAY_FOR_MS = 100_000;

/** What became of the last tap on a ticket (null = the recall) that the Relay was asked to do. */
export function askedOf(
  board: Pick<HqKitchenBoard, 'asked'>,
  ticketId: string | null,
  now: number,
): { waiting: boolean; problem: string | null } {
  const last: HqKitchenAsked | undefined = board.asked.find((a) => a.ticketId === ticketId);
  if (!last || last.status === 'done') return { waiting: false, problem: null };
  if (last.status === 'waiting') return { waiting: true, problem: null };
  if (now - Date.parse(last.createdAt) > SAY_FOR_MS) return { waiting: false, problem: null };
  return {
    waiting: false,
    problem:
      last.status === 'expired'
        ? 'The Relay did not answer in time, so nothing changed. Try again.'
        : (last.detail ?? 'The kitchen could not do this.'),
  };
}

// ─── kitchen display ────────────────────────────────────────────────────────

/** Oldest first, read across the columns like lines of text. */
export function pack<T>(tickets: readonly T[], columns: number): T[][] {
  const n = Math.max(1, columns);
  return Array.from({ length: n }, (_, c) => tickets.filter((_, i) => i % n === c));
}

// ─── kitchen stations ───────────────────────────────────────────────────────

export interface StationCard {
  id: string | null;
  name: string;
  new: number;
  preparing: number;
  ready: number;
  urgent: number;
  /** Seconds the oldest of today's open tickets waits. */
  oldest: number | null;
  average: number | null;
}

/** A card per station, and one for tickets without a station while there are any. Tickets of today only. */
export function stationCards(
  board: Pick<HqKitchenBoard, 'stations' | 'stationPace'>,
  tickets: readonly BoardTicket[],
  now: number,
): StationCard[] {
  const today = tickets.filter((t) => !t.older);
  const card = (id: string | null, name: string): StationCard => {
    const mine = today.filter((t) => t.stationId === id);
    const count = (column: Column) => mine.filter((t) => t.column === column).length;
    const open = mine.filter((t) => t.column !== 'ready');
    return {
      id,
      name,
      new: count('new'),
      preparing: count('preparing'),
      ready: count('ready'),
      urgent: open.filter((t) => isUrgent(t, now)).length,
      oldest: open.length ? Math.max(...open.map((t) => waited(t, now))) : null,
      average: board.stationPace.find((p) => p.stationId === id)?.averageSeconds ?? null,
    };
  };
  return [
    ...board.stations.map((s) => card(s.id, s.name)),
    ...(today.some((t) => t.stationId === null) ? [card(null, 'No station')] : []),
  ];
}

export interface Attention {
  key: string;
  kind: 'late' | 'ask' | 'ready' | 'older';
  title: string;
  detail: string;
  /** Null: more than one order. */
  orderId: string | null;
}

const FIRST: Attention['kind'][] = ['late', 'ask', 'ready', 'older'];

/** What needs a hand now: too long in the kitchen, a question nobody answered, food getting cold; each the longest wait first. */
export function attentionOf(
  tickets: readonly BoardTicket[],
  now: number,
  clock: Clock,
): Attention[] {
  const found: (Attention & { since: number })[] = [];
  for (const t of tickets) {
    if (t.older) continue;
    const name = `#${t.orderNumber} · ${shortWhere(t)}`;
    if (isUrgent(t, now))
      found.push({
        key: `late-${t.id}`,
        kind: 'late',
        orderId: t.orderId,
        title: `${name} is ${minutes(waited(t, now))} old`,
        detail: [t.stationName, itemsOf(t), personOf(t)].filter(Boolean).join(' · '),
        since: Date.parse(t.sentAt),
      });
    if (t.column === 'ready' && toneOf(t, now) !== 'none')
      found.push({
        key: `ready-${t.id}`,
        kind: 'ready',
        orderId: t.orderId,
        title: `${name} has been ready for ${minutes(waited(t, now))}`,
        detail: `${t.stationName} · ${itemsOf(t)}`,
        since: Date.parse(t.doneAt ?? t.sentAt),
      });
    for (const l of t.lines) {
      const ask = isOff(l) ? null : openAskOf(l);
      if (!ask) continue;
      const waiter = shortName(t.serverName);
      found.push({
        key: `ask-${l.id}`,
        kind: 'ask',
        orderId: t.orderId,
        title: `Can’t make ${l.quantity}× ${l.name} for ${name}`,
        detail: `${t.stationName} · ${ask.reason} · waiting for ${waiter ?? 'the waiter'} to answer`,
        since: Date.parse(ask.at),
      });
    }
  }
  const sorted = found
    .sort((a, b) => FIRST.indexOf(a.kind) - FIRST.indexOf(b.kind) || a.since - b.since)
    .map(({ since: _since, ...a }) => a);
  const older = tickets.filter((t) => t.older);
  if (older.length === 0) return sorted;
  const [first] = older;
  return [
    ...sorted,
    older.length === 1
      ? {
          key: 'older',
          kind: 'older',
          orderId: first!.orderId,
          title: `#${first!.orderNumber} · ${shortWhere(first!)} is from ${clock.day(first!.sentAt)}`,
          detail: `${first!.stationName} · ${itemsOf(first!)} · not finished that day`,
        }
      : {
          key: 'older',
          kind: 'older',
          orderId: null,
          title: `${older.length} tickets are from earlier days`,
          detail: `The oldest is #${first!.orderNumber} of ${clock.day(first!.sentAt)} · bump them if they were made`,
        },
  ];
}
