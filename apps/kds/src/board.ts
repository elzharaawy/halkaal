import {
  KITCHEN_LATE_MINUTES,
  KITCHEN_WARN_MINUTES,
  kitchenStateOf,
  openAskOf,
  type KitchenBoard,
  type KitchenLine,
  type KitchenStep,
  type KitchenTicket,
  type LineKitchen,
  type StationNumbers,
} from '@tably/domain';

/** Tickets younger than this are highlighted as just in (design: blue cards). */
export const FRESH_SECONDS = 3 * 60;

export type TicketTone = 'fresh' | 'normal' | 'warn' | 'late';

export const elapsedSeconds = (ticket: Pick<KitchenTicket, 'sentAt'>, now: number) =>
  Math.max(0, Math.floor((now - new Date(ticket.sentAt).getTime()) / 1000));

export function ticketTone(seconds: number): TicketTone {
  if (seconds >= KITCHEN_LATE_MINUTES * 60) return 'late';
  if (seconds >= KITCHEN_WARN_MINUTES * 60) return 'warn';
  if (seconds < FRESH_SECONDS) return 'fresh';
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

export interface StationChip {
  value: StationFilter;
  label: string;
  count: number;
}

/** A ticket of a station that was removed since is one without a station: nobody would find it otherwise. */
export function arrived(board: KitchenBoard): KitchenBoard {
  const known = new Set(board.stations.map((s) => s.id));
  return {
    ...board,
    tickets: board.tickets.map((t) =>
      t.stationId && !known.has(t.stationId) ? { ...t, stationId: null } : t,
    ),
  };
}

/** "All 9", "Grill 4", ... and "No station" only when such tickets exist, or that board is open. */
export function stationChips(
  board: Pick<KitchenBoard, 'stations' | 'tickets'>,
  open: StationFilter = 'all',
): StationChip[] {
  const chips: StationChip[] = [
    { value: 'all', label: 'All', count: board.tickets.length },
    ...board.stations.map((s) => ({
      value: s.id,
      label: s.name,
      count: board.tickets.filter((t) => t.stationId === s.id).length,
    })),
  ];
  const unassigned = board.tickets.filter((t) => t.stationId === null).length;
  if (unassigned > 0 || open === 'none')
    chips.push({ value: 'none', label: 'No station', count: unassigned });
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
export function stationCards(board: KitchenBoard, now: number): StationCard[] {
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

/** What Bump would make ready: everything left, but for what the waiter still has to answer. */
export const leftToMake = (ticket: Pick<KitchenTicket, 'lines'>): KitchenLine[] =>
  ticket.lines.filter(
    (l) =>
      l.status !== 'void' &&
      !l.kitchen?.readyAt &&
      !openAskOf(l) &&
      l.kitchen?.ask?.status !== 'refunded',
  );

/** Whether something on it waits for the waiter: Bump leaves such a ticket on the board. */
export const waitsForWaiter = (ticket: Pick<KitchenTicket, 'lines'>): boolean =>
  ticket.lines.some((l) => l.status !== 'void' && openAskOf(l));

const NOTHING: LineKitchen = {
  preparingAt: null,
  readyAt: null,
  servedAt: null,
  servedByName: null,
  ask: null,
};

/** The board as it will be once the server took the tap: a cook does not wait for the network. */
export const withStep = (
  board: KitchenBoard,
  lineId: string,
  step: KitchenStep,
  at: string,
): KitchenBoard => ({
  ...board,
  tickets: board.tickets.map((t) => ({
    ...t,
    lines: t.lines.map((l) => {
      if (l.id !== lineId || kitchenStateOf(l).state !== step.from) return l;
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
});

/** The server's answer in its place; a ticket that is done leaves the board. */
export const withTicket = (board: KitchenBoard, ticket: KitchenTicket): KitchenBoard =>
  arrived({
    ...board,
    tickets:
      ticket.status === 'done'
        ? board.tickets.filter((t) => t.id !== ticket.id)
        : board.tickets.map((t) => (t.id === ticket.id ? ticket : t)),
  });

/** Lines grouped by course, in course order. */
export function byCourse(lines: KitchenLine[]): [number, KitchenLine[]][] {
  const groups = new Map<number, KitchenLine[]>();
  for (const l of lines) groups.set(l.course, [...(groups.get(l.course) ?? []), l]);
  return [...groups.entries()].sort(([a], [b]) => a - b);
}

/** Rough card height in lines, to pack cards into columns. */
const weight = (t: KitchenTicket) =>
  3 +
  byCourse(t.lines).length +
  t.lines.reduce(
    (n, l) => n + 1.5 + l.modifiers.length + (l.note ? 1 : 0) + (l.kitchen?.ask ? 1.5 : 0),
    0,
  );

/**
 * Lay tickets out oldest first across `columns`, each into the currently shortest column, so the
 * oldest tickets sit along the top and the board reads left to right (design: kitchen-display).
 */
export function packColumns(tickets: KitchenTicket[], columns: number): KitchenTicket[][] {
  const cols = Array.from({ length: Math.max(1, columns) }, () => ({
    height: 0,
    items: [] as KitchenTicket[],
  }));
  for (const t of tickets) {
    const shortest = cols.reduce((a, b) => (b.height < a.height ? b : a));
    shortest.items.push(t);
    shortest.height += weight(t);
  }
  return cols.map((c) => c.items);
}

/** Footer line: "9 open tickets · average ticket time 7:48 · 2 over target". */
export function summary(
  board: Pick<KitchenBoard, 'tickets' | 'averageTicketSeconds'>,
  now: number,
): string {
  const open = board.tickets.length;
  const over = board.tickets.filter((t) => ticketTone(elapsedSeconds(t, now)) === 'late').length;
  return [
    `${open} open ticket${open === 1 ? '' : 's'}`,
    board.averageTicketSeconds === null
      ? 'no tickets bumped yet today'
      : `average ticket time ${formatElapsed(board.averageTicketSeconds)}`,
    `${over} over target`,
  ].join(' · ');
}

export const ticketTitle = (t: KitchenTicket) =>
  t.online
    ? `#${t.orderNumber} · ${t.online.guestName}`
    : (t.tableName ??
      (t.orderType === 'takeaway' ? `Takeaway #${t.orderNumber}` : `#${t.orderNumber}`));

/** "Marco R. · Dine-in"; an online order: "Online · pickup 18:45". */
export function ticketSubtitle(t: KitchenTicket): string {
  if (t.online) return `Online · pickup ${t.online.pickupLabel}`;
  const server = t.serverName
    ? (() => {
        const [first, ...rest] = t.serverName.trim().split(/\s+/);
        const last = rest.at(-1);
        return last ? `${first} ${last[0]!.toUpperCase()}.` : first;
      })()
    : null;
  return [server, t.orderType === 'takeaway' ? 'Takeaway' : 'Dine-in'].filter(Boolean).join(' · ');
}

/** Notes the kitchen must not miss (allergies) are shown in red capitals. */
export const isAlertNote = (note: string) => /allerg|coeliac|celiac|anaphyla/i.test(note);
