import {
  openAskOf,
  ORDER_TYPE_LABEL,
  SERVE_WARN_MINUTES,
  type HqKitchenAsked,
  type HqKitchenBoard,
  type KitchenLine,
  type KitchenTicket,
} from '@tably/domain';
import {
  byDay,
  elapsedSeconds,
  filterTickets,
  onScreen,
  stationCards,
  ticketTone,
  type StationFilter,
  type TapState,
} from '@tably/ui/kitchen';
import type { Clock } from './clock';

/*
 * HQ's kitchen pages. The board, its cards and their rules are the kitchen screen's own (`@tably/ui/kitchen`); here is what
 * only HQ shows around them, worked out from the same tickets and numbers.
 */

/** The station the address names; a link to one that is gone shows them all. */
export function stationIn(
  params: URLSearchParams,
  stations: readonly { id: string }[],
): StationFilter {
  const wanted = params.get('station');
  return wanted === 'none' || stations.some((s) => s.id === wanted) ? wanted! : 'all';
}

// ─── a venue with a Relay ───────────────────────────────────────────────────

/** Why nothing can be tapped here, and how old the picture is; null when it can. */
export function closedBecause(
  board: Pick<HqKitchenBoard, 'link' | 'relayTooOld' | 'relaySeenAt' | 'location'>,
  now: number,
  clock: Clock,
): string | null {
  const relay = `The Relay at ${board.location.name}`;
  if (board.link === 'relay_offline') {
    const at = board.relaySeenAt;
    const seen = at
      ? `This is the kitchen as it was ${minutes((now - Date.parse(at)) / 1000)} ago (${
          clock.isoDay(at) === clock.isoDay(now) ? clock.time(at) : clock.dayTime(at)
        }).`
      : 'It has not sent anything yet.';
    return `${relay} cannot be reached. ${seen} You can change tickets here again once it is back; its own kitchen screens go on working.`;
  }
  if (board.link === 'relay' && board.relayTooOld)
    return `${relay} is too old to take changes from HQ, so this page only shows its tickets. Use the kitchen screen until it is updated.`;
  return null;
}

/** How long the page says that the Relay did not do something. */
const SAY_FOR_MS = 100_000;

/** What became of the last tap on a ticket (null = the recall) that the Relay was asked to do. */
export function askedOf(
  board: Pick<HqKitchenBoard, 'asked'>,
  ticketId: string | null,
  now: number,
): TapState {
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

// ─── words ──────────────────────────────────────────────────────────────────

export const minutes = (seconds: number): string =>
  seconds < 60 ? '<1 min' : `${Math.floor(seconds / 60)} min`;

/** In a sentence: "Table 4", "Table T1"; a table that has a name of its own keeps it: "Bar 2". */
export const tableLabel = (name: string): string =>
  /^[a-z]{0,2}-?\d+[a-z]?$/i.test(name.trim()) ? `Table ${name.trim()}` : name.trim();

/** Marco Rossi = "Marco R." */
export function shortName(name: string | null): string | null {
  const [first, ...rest] = (name ?? '').trim().split(/\s+/);
  if (!first) return null;
  const last = rest.at(-1);
  return last ? `${first} ${last[0]!.toUpperCase()}.` : first;
}

/** "Table 5", "Takeaway", "Delivery", "Online" */
export const shortWhere = (t: KitchenTicket): string =>
  t.online
    ? 'Online'
    : t.tableName
      ? tableLabel(t.tableName)
      : t.orderType === 'dine_in'
        ? 'Dine-in'
        : ORDER_TYPE_LABEL[t.orderType];

/** Cancelled, or given back after it was paid: nothing to make or to serve. */
const isOff = (l: KitchenLine): boolean =>
  l.status === 'void' || l.kitchen?.ask?.status === 'refunded';

const itemsOf = (t: KitchenTicket): string =>
  t.lines
    .filter((l) => !isOff(l))
    .map((l) => `${l.quantity}× ${l.name}`)
    .join(', ');

const stationOf = (board: Pick<HqKitchenBoard, 'stations'>, t: KitchenTicket): string =>
  board.stations.find((s) => s.id === t.stationId)?.name ?? 'No station';

// ─── kitchen stations ───────────────────────────────────────────────────────

type Counted = Pick<
  HqKitchenBoard,
  'stations' | 'numbers' | 'tickets' | 'toBump' | 'readyTickets' | 'olderTicketIds'
>;

/** Seconds finished food waits to be served. */
const waited = (t: KitchenTicket, now: number): number =>
  Math.max(0, Math.floor((now - Date.parse(t.doneAt ?? t.sentAt)) / 1000));

/** The page's figures: the sum of its station cards, and who waits longest. */
export function figuresOf(board: Counted, now: number) {
  const all = stationCards(board, now).at(-1)!;
  const late = byDay(board, board.tickets).today.find(
    (t) => ticketTone(elapsedSeconds(t, now)) === 'late',
  );
  return {
    fresh: all.new,
    preparing: all.preparing,
    ready: all.ready,
    urgent: all.urgent,
    late: late
      ? {
          orderNumber: late.orderNumber,
          where: shortWhere(late),
          station: stationOf(board, late),
        }
      : null,
    longestWait: board.readyTickets.length
      ? Math.max(...board.readyTickets.map((t) => waited(t, now)))
      : null,
    /** Ready after their bill was paid: on no station's card, and somebody still has to bring it. */
    onPaidBills: Math.max(0, board.readyTickets.length - all.ready),
  };
}

/** What a station's card has below its numbers: seconds its oldest open ticket of today waits, and its average today. */
export function paceOf(
  board: Pick<
    HqKitchenBoard,
    'tickets' | 'olderTicketIds' | 'stationPace' | 'averageTicketSeconds'
  >,
  station: StationFilter,
  now: number,
): { oldest: number | null; average: number | null } {
  const open = filterTickets(byDay(board, board.tickets).today, station);
  return {
    oldest: open.length ? Math.max(...open.map((t) => elapsedSeconds(t, now))) : null,
    average:
      station === 'all'
        ? board.averageTicketSeconds
        : (board.stationPace.find((p) => p.stationId === (station === 'none' ? null : station))
            ?.averageSeconds ?? null),
  };
}

export interface Attention {
  key: string;
  kind: 'late' | 'ask' | 'ready' | 'older';
  title: string;
  detail: string;
  /** Null: more than one order. */
  orderId: string | null;
  /** The ticket whose food can be marked served. */
  toServe: string | null;
}

const FIRST: Attention['kind'][] = ['late', 'ask', 'ready', 'older'];

/** What needs a hand now: too long in the kitchen, a question nobody answered, food getting cold; each the longest wait first. */
export function attentionOf(board: Counted, now: number, clock: Clock): Attention[] {
  const found: (Attention & { since: number })[] = [];
  const nameOf = (t: KitchenTicket) => `#${t.orderNumber} · ${shortWhere(t)}`;
  for (const t of byDay(board, board.tickets).today) {
    const seconds = elapsedSeconds(t, now);
    if (ticketTone(seconds) === 'late')
      found.push({
        key: `late-${t.id}`,
        kind: 'late',
        orderId: t.orderId,
        toServe: null,
        title: `${nameOf(t)} is ${minutes(seconds)} old`,
        // Who to ask about it: the guest of an online order, else the waiter.
        detail: [
          stationOf(board, t),
          itemsOf(t),
          t.online ? t.online.guestName : shortName(t.serverName),
        ]
          .filter(Boolean)
          .join(' · '),
        since: Date.parse(t.sentAt),
      });
    for (const l of t.lines) {
      const ask = isOff(l) ? null : openAskOf(l);
      if (!ask) continue;
      found.push({
        key: `ask-${l.id}`,
        kind: 'ask',
        orderId: t.orderId,
        toServe: null,
        title: `Can’t make ${l.quantity}× ${l.name} for ${nameOf(t)}`,
        detail: `${stationOf(board, t)} · ${ask.reason} · waiting for ${shortName(t.serverName) ?? 'the waiter'} to answer`,
        since: Date.parse(ask.at),
      });
    }
  }
  for (const t of board.readyTickets) {
    const seconds = waited(t, now);
    if (seconds < SERVE_WARN_MINUTES * 60) continue;
    found.push({
      key: `ready-${t.id}`,
      kind: 'ready',
      orderId: t.orderId,
      toServe: t.id,
      title: `${nameOf(t)} has been ready for ${minutes(seconds)}`,
      detail: `${stationOf(board, t)} · ${itemsOf(t)}`,
      since: Date.parse(t.doneAt ?? t.sentAt),
    });
  }
  const sorted = found
    .sort((a, b) => FIRST.indexOf(a.kind) - FIRST.indexOf(b.kind) || a.since - b.since)
    .map(({ since: _since, ...a }) => a);
  const { older } = byDay(board, onScreen(board));
  const [first] = older;
  if (!first) return sorted;
  const common = { key: 'older', kind: 'older', toServe: null } as const;
  return [
    ...sorted,
    older.length === 1
      ? {
          ...common,
          orderId: first.orderId,
          title: `${nameOf(first)} is from ${clock.day(first.sentAt)}`,
          detail: `${stationOf(board, first)} · ${itemsOf(first)} · ${first.status === 'done' ? 'finished, and never bumped' : 'not finished that day'}`,
        }
      : {
          ...common,
          orderId: null,
          title: `${older.length} tickets are from earlier days`,
          detail: `The oldest is #${first.orderNumber} of ${clock.day(first.sentAt)} · bump them if they were made`,
        },
  ];
}
