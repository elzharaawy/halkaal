import {
  KITCHEN_LATE_MINUTES,
  KITCHEN_WARN_MINUTES,
  type KitchenBoard,
  type KitchenLine,
  type KitchenTicket,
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

/** "All 9", "Grill 4", ... and "No station" only when such tickets exist. */
export function stationChips(board: Pick<KitchenBoard, 'stations' | 'tickets'>): StationChip[] {
  const chips: StationChip[] = [
    { value: 'all', label: 'All', count: board.tickets.length },
    ...board.stations.map((s) => ({
      value: s.id,
      label: s.name,
      count: board.tickets.filter((t) => t.stationId === s.id).length,
    })),
  ];
  const unassigned = board.tickets.filter((t) => t.stationId === null).length;
  if (unassigned > 0) chips.push({ value: 'none', label: 'No station', count: unassigned });
  return chips;
}

/**
 * Tickets no kitchen has, waiting while the screen shows one kitchen only: nobody there would see them. 0 when the
 * screen shows them already.
 */
export const unseenWithoutStation = (tickets: KitchenTicket[], active: StationFilter): number =>
  active === 'all' || active === 'none' ? 0 : filterTickets(tickets, 'none').length;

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
  t.lines.reduce((n, l) => n + 1 + l.modifiers.length + (l.note ? 1 : 0), 0);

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
