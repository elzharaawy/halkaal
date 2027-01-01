import {
  KITCHEN_LATE_MINUTES,
  KITCHEN_WARN_MINUTES,
  kitchenStateOf,
  openAskOf,
  ORDER_TYPE_LABEL,
  type KitchenBoard,
  type KitchenLine,
  type KitchenState,
  type KitchenTicket,
  type LineKitchen,
  type StationNumbers,
  type TicketStep,
} from '@tably/domain';

/*
 * The rules of the kitchen's board, for the kitchen screen and for HQ's kitchen pages: what both show is worked out here
 * and nowhere else.
 */

export type TicketTone = 'normal' | 'warn' | 'late';

/** How long the kitchen has had it. A finished ticket stands still at the time it took. */
export const elapsedSeconds = (
  ticket: Pick<KitchenTicket, 'sentAt'> & { doneAt?: string | null },
  now: number,
) =>
  Math.max(
    0,
    Math.floor(
      ((ticket.doneAt ? Date.parse(ticket.doneAt) : now) - Date.parse(ticket.sentAt)) / 1000,
    ),
  );

export function ticketTone(seconds: number): TicketTone {
  if (seconds >= KITCHEN_LATE_MINUTES * 60) return 'late';
  if (seconds >= KITCHEN_WARN_MINUTES * 60) return 'warn';
  return 'normal';
}

/** "7:45", "16:42", "75:03": minutes and seconds since the ticket went out. */
export function formatElapsed(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Which tickets a station filter shows. `all` shows everything; `none` is "no station". */
export type StationFilter = 'all' | 'none' | (string & {});

export function filterTickets(tickets: KitchenTicket[], filter: StationFilter): KitchenTicket[] {
  if (filter === 'all') return tickets;
  if (filter === 'none') return tickets.filter((t) => t.stationId === null);
  return tickets.filter((t) => t.stationId === filter);
}

/** Every ticket on the screen: to make, and finished but not bumped. Oldest first. */
export const onScreen = (board: Pick<KitchenBoard, 'tickets' | 'toBump'>): KitchenTicket[] =>
  [...board.tickets, ...(board.toBump ?? [])].sort(
    (a, b) => Date.parse(a.sentAt) - Date.parse(b.sentAt) || a.id.localeCompare(b.id),
  );

/**
 * Tickets of an earlier trading day stand apart: nobody waits for them any more, so they are in none of today's numbers.
 * A Relay from before this does not say which they are.
 */
export function byDay(
  board: Pick<KitchenBoard, 'olderTicketIds'>,
  tickets: KitchenTicket[],
): { today: KitchenTicket[]; older: KitchenTicket[] } {
  const ids = new Set(board.olderTicketIds);
  return {
    today: tickets.filter((t) => !ids.has(t.id)),
    older: tickets.filter((t) => ids.has(t.id)),
  };
}

/** "Dec 30", on the location's calendar. */
export const dayOf = (at: string, timeZone: string | undefined): string =>
  new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone });

export interface StationChip {
  value: StationFilter;
  label: string;
  count: number;
}

/** A ticket of a station that was removed since is one without a station: nobody would find it otherwise. */
export function arrived<B extends KitchenBoard>(board: B): B {
  const known = new Set(board.stations.map((s) => s.id));
  const placed = (t: KitchenTicket) =>
    t.stationId && !known.has(t.stationId) ? { ...t, stationId: null } : t;
  return {
    ...board,
    tickets: board.tickets.map(placed),
    toBump: (board.toBump ?? []).map(placed),
  };
}

/** "All 9", "Grill 4", ... and "No station" only when such tickets exist, or that board is open. */
export function stationChips(
  board: Pick<KitchenBoard, 'stations' | 'tickets' | 'toBump' | 'olderTicketIds'>,
  open: StationFilter = 'all',
): StationChip[] {
  const all = onScreen(board);
  const shown = byDay(board, all).today;
  const chips: StationChip[] = [
    { value: 'all', label: 'All', count: shown.length },
    ...board.stations.map((s) => ({
      value: s.id,
      label: s.name,
      count: shown.filter((t) => t.stationId === s.id).length,
    })),
  ];
  if (open === 'none' || all.some((t) => t.stationId === null))
    chips.push({
      value: 'none',
      label: 'No station',
      count: shown.filter((t) => t.stationId === null).length,
    });
  return chips;
}

/**
 * Tickets no kitchen has, waiting while the screen shows one kitchen only: nobody there would see them. 0 when the
 * screen shows them already.
 */
export const unseenWithoutStation = (tickets: KitchenTicket[], active: StationFilter): number =>
  active === 'all' || active === 'none' ? 0 : filterTickets(tickets, 'none').length;

// ─── the start page ─────────────────────────────────────────────────────────

export interface StationCard extends Omit<StationNumbers, 'stationId'> {
  value: StationFilter;
  label: string;
}

const COUNTS = ['new', 'preparing', 'ready', 'urgent', 'older'] as const;

/** A card per station, one for tickets without, and one for all of them together. */
export function stationCards(
  board: Pick<KitchenBoard, 'stations' | 'tickets' | 'numbers'>,
  now: number,
): StationCard[] {
  const numbers =
    board.numbers ??
    // A Relay or API from before the start page knows whole tickets only: none is preparing or waits to be served.
    [...board.stations.map((s) => s.id), null].map((stationId): StationNumbers => {
      const open = board.tickets.filter((t) => t.stationId === stationId);
      return {
        stationId,
        new: open.length,
        preparing: 0,
        ready: 0,
        urgent: open.filter((t) => ticketTone(elapsedSeconds(t, now)) === 'late').length,
        older: 0,
      };
    });
  const cards = numbers.map(({ stationId, ...n }): StationCard => ({
    ...n,
    value: stationId ?? 'none',
    label: board.stations.find((s) => s.id === stationId)?.name ?? 'No station',
  }));
  const all: StationCard = {
    value: 'all',
    label: 'All stations',
    new: 0,
    preparing: 0,
    ready: 0,
    urgent: 0,
    older: 0,
  };
  for (const card of cards) for (const k of COUNTS) all[k] += card[k];
  return [...cards, all];
}

// ─── items ──────────────────────────────────────────────────────────────────

/** What is still to be made: everything left, but for what the waiter still has to answer. */
export const leftToMake = (ticket: Pick<KitchenTicket, 'lines'>): KitchenLine[] =>
  ticket.lines.filter(
    (l) =>
      l.status !== 'void' &&
      !l.kitchen?.readyAt &&
      !openAskOf(l) &&
      l.kitchen?.ask?.status !== 'refunded',
  );

/** Whether something on it waits for the waiter: such a ticket is not finished. */
export const waitsForWaiter = (ticket: Pick<KitchenTicket, 'lines'>): boolean =>
  ticket.lines.some((l) => l.status !== 'void' && openAskOf(l));

// ─── the three lanes ────────────────────────────────────────────────────────

export const LANES = ['start', 'cooking', 'finish'] as const;
export type Lane = (typeof LANES)[number];

/**
 * Start: nothing on it was started. Finish: nothing is left to make. Cooking: everything between, and a ticket that waits
 * for the waiter's answer.
 */
export function laneOf(ticket: Pick<KitchenTicket, 'status' | 'lines'>): Lane {
  if (waitsForWaiter(ticket)) return 'cooking';
  if (ticket.status === 'done' || leftToMake(ticket).length === 0) return 'finish';
  return ticket.lines.some((l) => l.status !== 'void' && kitchenStateOf(l).state !== 'sent')
    ? 'cooking'
    : 'start';
}

export function byLane(tickets: KitchenTicket[]): Record<Lane, KitchenTicket[]> {
  const lanes: Record<Lane, KitchenTicket[]> = { start: [], cooking: [], finish: [] };
  for (const t of tickets) lanes[laneOf(t)].push(t);
  return lanes;
}

/** What the big button of a lane does to each item, from what the screen shows now. */
export const laneSteps = (ticket: Pick<KitchenTicket, 'lines'>, to: 'preparing' | 'ready') =>
  leftToMake(ticket).flatMap((l): TicketStep[] => {
    const from = kitchenStateOf(l).state;
    return from === to ? [] : [{ lineId: l.id, from, to }];
  });

/** An item says how far it is where that is not what its card says already. */
export const standsOut = (lane: Lane, line: KitchenLine): boolean =>
  line.status !== 'void' &&
  kitchenStateOf(line).state !== { start: 'sent', cooking: 'preparing', finish: 'ready' }[lane];

const NOTHING: LineKitchen = {
  preparingAt: null,
  readyAt: null,
  servedAt: null,
  servedByName: null,
  ask: null,
};

/** Each ticket in its own list: with the last item ready it is finished, and an undo makes it one to make again. */
function sorted<B extends KitchenBoard>(board: B, tickets: KitchenTicket[], at: string): B {
  const settled = tickets.map((t): KitchenTicket => {
    const done = laneOf({ ...t, status: 'new' }) === 'finish';
    if (done === (t.status === 'done')) return t;
    return { ...t, status: done ? 'done' : 'new', doneAt: done ? at : null, bumpedAt: null };
  });
  return {
    ...board,
    tickets: settled.filter((t) => t.status !== 'done'),
    toBump: settled.filter((t) => t.status === 'done'),
  };
}

/** The board as it will be once the server took the tap: a cook does not wait for the network. */
export const withSteps = <B extends KitchenBoard>(
  board: B,
  steps: readonly { lineId: string; from: KitchenState; to: KitchenState }[],
  at: string,
): B =>
  sorted(
    board,
    onScreen(board).map((t) => ({
      ...t,
      lines: t.lines.map((l) => {
        const step = steps.find((s) => s.lineId === l.id);
        if (!step || kitchenStateOf(l).state !== step.from) return l;
        const k = l.kitchen ?? NOTHING;
        const kitchen =
          step.to === 'ready'
            ? { ...k, readyAt: at }
            : step.to === 'sent'
              ? { ...k, preparingAt: null, readyAt: null }
              : { ...k, preparingAt: k.preparingAt ?? at, readyAt: null };
        return { ...l, kitchen };
      }),
    })),
    at,
  );

/** Bumped: off the screen. */
export const withoutTicket = <B extends KitchenBoard>(board: B, id: string): B => ({
  ...board,
  tickets: board.tickets.filter((t) => t.id !== id),
  toBump: (board.toBump ?? []).filter((t) => t.id !== id),
});

/** The server's answer in its place. A bumped ticket leaves, and one that was recalled comes back. */
export function withTicket<B extends KitchenBoard>(board: B, ticket: KitchenTicket): B {
  const rest = withoutTicket(board, ticket.id);
  // One from before the bump was kept says only that it is done.
  if (ticket.status === 'done' && ticket.bumpedAt !== null) return rest;
  return arrived(
    ticket.status === 'done'
      ? { ...rest, toBump: [...rest.toBump!, ticket] }
      : { ...rest, tickets: [...rest.tickets, ticket] },
  );
}

/** Lines grouped by course, in course order. */
export function byCourse(lines: KitchenLine[]): [number, KitchenLine[]][] {
  const groups = new Map<number, KitchenLine[]>();
  for (const l of lines) groups.set(l.course, [...(groups.get(l.course) ?? []), l]);
  return [...groups.entries()].sort(([a], [b]) => a - b);
}

/** The bottom bar: "8 open tickets", "12 finished today · average 7:48", and how many took too long. All of today. */
export function summary(
  board: Pick<
    KitchenBoard,
    'tickets' | 'toBump' | 'olderTicketIds' | 'doneToday' | 'averageTicketSeconds'
  >,
  now: number,
) {
  const shown = byDay(board, onScreen(board)).today;
  return {
    open: `${shown.length} open ${shown.length === 1 ? 'ticket' : 'tickets'}`,
    today:
      board.averageTicketSeconds === null
        ? 'No tickets bumped yet today'
        : `${board.doneToday} finished today · average ${formatElapsed(board.averageTicketSeconds)}`,
    over: shown.filter((t) => ticketTone(elapsedSeconds(t, now)) === 'late').length,
  };
}

export const ticketTitle = (t: KitchenTicket) =>
  t.online
    ? `#${t.orderNumber} · ${t.online.guestName}`
    : (t.tableName ??
      (t.orderType === 'dine_in'
        ? `#${t.orderNumber}`
        : `${ORDER_TYPE_LABEL[t.orderType]} #${t.orderNumber}`));

/** "Marco R. · Dine-in"; a delivery: "For Lucia · Marco R."; an online order: "Online · pickup 18:45". */
export function ticketSubtitle(t: KitchenTicket): string {
  if (t.online) return `Online · pickup ${t.online.pickupLabel}`;
  const server = t.serverName
    ? (() => {
        const [first, ...rest] = t.serverName.trim().split(/\s+/);
        const last = rest.at(-1);
        return last ? `${first} ${last[0]!.toUpperCase()}.` : first;
      })()
    : null;
  if (t.deliveryName) return [`For ${t.deliveryName}`, server].filter(Boolean).join(' · ');
  return [server, t.orderType === 'dine_in' ? 'Dine-in' : ORDER_TYPE_LABEL[t.orderType]]
    .filter(Boolean)
    .join(' · ');
}

/** Notes the kitchen must not miss (allergies) are shown in red capitals. */
export const isAlertNote = (note: string) => /allerg|coeliac|celiac|anaphyla/i.test(note);
