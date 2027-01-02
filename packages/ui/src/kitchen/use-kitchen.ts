import type {
  CantMake,
  KitchenBoard,
  KitchenLine,
  KitchenStep,
  KitchenTicket,
  TicketStep,
} from '@tably/domain';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  arrived,
  laneSteps,
  ticketTitle,
  withoutTicket,
  withSteps,
  withTicket,
  type Lane,
} from './board';

/**
 * Who keeps the tickets: the venue's own server for a kitchen screen, HQ's for its pages. A change answers the ticket as
 * it now is, or null when it was only asked for (HQ, at a venue whose Relay makes the change).
 */
export interface KitchenServer<B extends KitchenBoard = KitchenBoard> {
  board: () => Promise<B>;
  /** Several items in one tap: Start cooking, Finish cooking. */
  steps: (ticketId: string, steps: TicketStep[]) => Promise<KitchenTicket | null>;
  step: (ticketId: string, lineId: string, step: KitchenStep) => Promise<KitchenTicket | null>;
  cantMake: (ticketId: string, lineId: string, ask: CantMake) => Promise<KitchenTicket | null>;
  canMake: (ticketId: string, lineId: string, askId: string) => Promise<KitchenTicket | null>;
  bump: (ticketId: string) => Promise<KitchenTicket | null>;
  recall: () => Promise<KitchenTicket | null>;
  /** What went wrong, for the person who tapped; null when it has no words for it. */
  says: (error: unknown) => string | null;
}

/** What can be tapped on the board. */
export interface KitchenActions {
  /** The big button of a lane: start all of it, finish what is left, or take it off the screen. */
  move: (ticket: KitchenTicket, lane: Lane) => void;
  step: (ticket: KitchenTicket, line: KitchenLine, to: KitchenStep) => void;
  ask: (ticket: KitchenTicket, line: KitchenLine, ask: CantMake) => void;
  withdraw: (ticket: KitchenTicket, line: KitchenLine, askId: string) => void;
  recall: () => void;
}

export interface KitchenNotice {
  /** The ticket, or whatever else was tapped; null for the recall. */
  about: string | null;
  text: string;
}

export interface KitchenOptions<B extends KitchenBoard> {
  /** The board the page came with, if it did. */
  loaded?: B;
  /** How often to read it again. */
  every?: (board: B | null) => number;
  /** Whether the board may show a change before the server made it. Not where it is only asked for. */
  atOnce?: (board: B) => boolean;
  /** Read only while somebody looks at it. A kitchen screen always does: its Relay counts it as online by that. */
  whileSeen?: boolean;
}

export interface Kitchen<B extends KitchenBoard = KitchenBoard> {
  board: B | null;
  /** The server's clock: the timers must not depend on how this device's is set. */
  now: number;
  /** Reads that failed one after another, and the last reason. */
  missed: number;
  error: unknown;
  /** What the last tap came to, when there is something to say. */
  notice: KitchenNotice | null;
  /** What was tapped and not answered yet. */
  sending: readonly (string | null)[];
  /** Whether a tap shows before the server made it. */
  atOnce: boolean;
  actions: KitchenActions;
  reload: () => Promise<void>;
  /** A change of the app's own, in turn with the others; true when it worked. */
  change: (
    about: string | null,
    request: () => Promise<KitchenTicket | null>,
    failed: string,
  ) => Promise<boolean>;
  says: KitchenServer['says'];
}

const EVERY_MS = 5_000;

/** The server's clock, every second. */
function useServerNow(now: string | undefined): number {
  const at = now === undefined ? null : Date.parse(now);
  const [time, setTime] = useState(() => at ?? Date.now());
  /** How far this device's clock is behind. The quickest answer says it best. */
  const gap = useRef<number | null>(null);
  useEffect(() => {
    if (at !== null) {
      const seen = at - Date.now();
      gap.current =
        gap.current === null || Math.abs(seen - gap.current) > 5_000
          ? seen
          : Math.max(seen, gap.current);
    }
    const timer = setInterval(() => setTime(Date.now() + (gap.current ?? 0)), 1_000);
    return () => clearInterval(timer);
  }, [at]);
  return at === null ? time : Math.max(time, at);
}

/**
 * The kitchen's board, kept up to date, and the taps on it. A tap shows at once and goes to the server after the ones
 * before it; what the server then says counts. `server` has to stay the same object.
 */
export function useKitchen<B extends KitchenBoard>(
  server: KitchenServer<B>,
  { loaded, every, atOnce, whileSeen = false }: KitchenOptions<B> = {},
): Kitchen<B> {
  const [board, setBoard] = useState<B | null>(() => (loaded ? arrived(loaded) : null));
  const [failure, setFailure] = useState<{ missed: number; error: unknown }>({
    missed: 0,
    error: null,
  });
  const [notice, setNotice] = useState<KitchenNotice | null>(null);
  const [sending, setSending] = useState<readonly (string | null)[]>([]);
  const now = useServerNow(board?.now);
  /** Changes go one after another, as they were tapped. `count` goes up with each one sent and answered. */
  const changes = useRef({ last: Promise.resolve() as Promise<unknown>, waiting: 0, count: 0 });
  /** Reads may overtake each other: an older one is not shown after a newer. */
  const reads = useRef({ asked: 0, shown: 0 });

  const load = useCallback(async () => {
    const { count } = changes.current;
    const no = (reads.current.asked += 1);
    try {
      const fresh = arrived(await server.board());
      setFailure({ missed: 0, error: null });
      // A change was tapped meanwhile: this is the board from before it, and the change reads it again.
      if (changes.current.waiting > 0 || changes.current.count !== count) return;
      if (no < reads.current.shown) return;
      reads.current.shown = no;
      setBoard(fresh);
    } catch (error) {
      setFailure((f) => ({ missed: f.missed + 1, error }));
    }
  }, [server]);

  const pause = every?.(board) ?? EVERY_MS;
  const first = loaded === undefined;
  useEffect(() => {
    if (!first) return;
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [first, load]);
  useEffect(() => {
    let busy = false;
    const again = async () => {
      if (busy || (whileSeen && document.visibilityState !== 'visible')) return;
      busy = true;
      await load();
      busy = false;
    };
    const timer = setInterval(() => void again(), pause);
    const back = () => void again();
    if (whileSeen) document.addEventListener('visibilitychange', back);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', back);
    };
  }, [load, pause, whileSeen]);

  const send = async (
    about: string | null,
    request: () => Promise<KitchenTicket | null>,
    failed: string,
    soon?: (b: B) => B,
  ): Promise<{ ticket: KitchenTicket | null } | null> => {
    const c = changes.current;
    c.waiting += 1;
    c.count += 1;
    setSending((all) => [...all, about]);
    if (soon) setBoard((b) => b && ((atOnce?.(b) ?? true) ? soon(b) : b));
    const sent = c.last.then(request);
    c.last = sent.catch(() => undefined);
    try {
      const ticket = await sent;
      // More taps are on their way: the board already shows them, this answer does not know them.
      if (ticket && c.waiting === 1) setBoard((b) => b && withTicket(b, ticket));
      setNotice(null);
      return { ticket };
    } catch (e) {
      setNotice({ about, text: server.says(e) ?? failed });
      return null;
    } finally {
      c.waiting -= 1;
      c.count += 1;
      const done = () =>
        setSending((all) => {
          const i = all.indexOf(about);
          return all.filter((_, at) => at !== i);
        });
      // Until the board knows about it, the tap stays "on its way".
      if (c.waiting === 0) void load().then(done);
      else done();
    }
  };

  const at = () => new Date(now).toISOString();
  const actions: KitchenActions = {
    move: (ticket, lane) => {
      if (lane === 'finish') {
        void send(
          ticket.id,
          () => server.bump(ticket.id),
          'Could not bump the ticket',
          (b) => withoutTicket(b, ticket.id),
        );
        return;
      }
      const steps = laneSteps(ticket, lane === 'start' ? 'preparing' : 'ready');
      void send(
        ticket.id,
        () => server.steps(ticket.id, steps),
        'Could not save that',
        (b) => withSteps(b, steps, at()),
      );
    },
    step: (ticket, line, to) =>
      void send(
        ticket.id,
        () => server.step(ticket.id, line.id, to),
        'Could not save that',
        (b) => withSteps(b, [{ lineId: line.id, ...to }], at()),
      ),
    ask: (ticket, line, ask) =>
      void send(
        ticket.id,
        () => server.cantMake(ticket.id, line.id, ask),
        'Could not tell the waiter',
      ),
    withdraw: (ticket, line, askId) =>
      void send(ticket.id, () => server.canMake(ticket.id, line.id, askId), 'Could not save that'),
    recall: () =>
      void send(null, server.recall, 'Could not recall').then((done) => {
        if (done?.ticket) setNotice({ about: null, text: `Recalled ${ticketTitle(done.ticket)}` });
      }),
  };

  return {
    board,
    now,
    ...failure,
    notice,
    sending,
    atOnce: board === null || (atOnce?.(board) ?? true),
    actions,
    reload: load,
    change: async (about, request, failed) => (await send(about, request, failed)) !== null,
    says: server.says,
  };
}
