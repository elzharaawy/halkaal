import {
  courseName,
  KITCHEN_STATE_LABEL,
  kitchenStateOf,
  nextStep,
  openAskOf,
  undoStep,
  type KitchenLine,
  type KitchenTicket,
} from '@tably/domain';
import { Undo2, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { Badge } from '../components/badge';
import { kitchenStateTone } from '../components/kitchen-state';
import { cn } from '../lib/cn';
import {
  byCourse,
  elapsedSeconds,
  formatElapsed,
  isAlertNote,
  leftToMake,
  standsOut,
  ticketSubtitle,
  ticketTitle,
  ticketTone,
  type Lane,
} from './board';
import { LANE, TONE } from './tones';
import type { KitchenActions } from './use-kitchen';

/** A tap that HQ asked of a venue's Relay: not done yet, or why it was not done. */
export interface TapState {
  waiting: boolean;
  problem: string | null;
}

/** What every card of a board is drawn with. */
export interface CardContext {
  courseNames: readonly string[];
  /** Station names by id, for the compact card. */
  stations: readonly { id: string; name: string }[];
  now: number;
  /** No connection: the last known state, and nothing to tap. */
  cutOff: boolean;
  /** Null: only to look at, so there are no buttons at all. */
  actions: KitchenActions | null;
  /** "Can't make this": opens its dialog. */
  onCantMake: (ticket: KitchenTicket, line: KitchenLine) => void;
  tap: (ticketId: string) => TapState;
  /** HQ makes the name a link to the order. */
  title?: (ticket: KitchenTicket, name: string) => ReactNode;
  /** HQ's list for a manager: smaller, with the order number and the station, and one button per ticket. */
  compact: boolean;
}

const focus =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary';
/** Drawn 36px wide, 48px to the finger. */
const side = cn(
  'group/side flex size-6 shrink-0 items-center justify-center rounded-md disabled:opacity-40',
  focus,
);
const face =
  'flex size-4.5 items-center justify-center rounded-md bg-muted text-muted-foreground transition-colors group-hover/side:bg-border group-hover/side:text-foreground [&_svg]:size-2.5';

/** One item: the row is the button for its next step; beside it the way back, and "Can't make this". */
function ItemRow({
  ticket,
  line: l,
  lane,
  blocked,
  actions: all,
  onCantMake,
  compact,
}: {
  ticket: KitchenTicket;
  line: KitchenLine;
  lane: Lane;
  blocked: boolean;
} & Pick<CardContext, 'actions' | 'onCantMake' | 'compact'>) {
  const actions = compact ? null : all;
  const isVoid = l.status === 'void';
  const { state } = kitchenStateOf(l);
  const ask = openAskOf(l);
  const last = l.kitchen?.ask;
  const next = !actions || isVoid || ask ? null : nextStep(state);
  const undo = !actions || isVoid || ask ? null : undoStep(l);
  const small = compact ? 'text-body-sm' : 'text-body';
  const text = (
    <>
      <span className={cn('text-body font-medium tabular-nums', !isVoid && 'text-primary')}>
        {l.quantity}×
      </span>
      <span className="flex flex-wrap items-center gap-x-1 gap-y-0.5">
        <span className={cn('font-semibold', compact ? 'text-body' : 'text-title-sm')}>
          {l.name}
          {isVoid ? <span className="sr-only"> (void)</span> : null}
        </span>
        {standsOut(lane, l) ? (
          <Badge tone={kitchenStateTone[state]}>{KITCHEN_STATE_LABEL[state]}</Badge>
        ) : null}
      </span>
      {l.modifiers.map((m, i) => (
        <span key={`${m}-${i}`} className={cn('col-start-2 text-muted-foreground', small)}>
          + {m}
        </span>
      ))}
      {l.seat !== null ? (
        <span className={cn('col-start-2 text-muted-foreground', small)}>Seat {l.seat}</span>
      ) : null}
      {l.note ? (
        isAlertNote(l.note) ? (
          <span className={cn('col-start-2 font-bold uppercase text-danger', small)}>
            ! {l.note}
          </span>
        ) : (
          <span className={cn('col-start-2', small)}>{l.note}</span>
        )
      ) : null}
    </>
  );
  const box = cn(
    'grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)] content-center items-baseline gap-x-1 rounded-md text-left wrap-anywhere',
    compact ? 'py-0.25' : 'min-h-6 py-0.5',
  );
  return (
    <li
      className={cn(
        isVoid && 'text-muted-foreground line-through',
        standsOut(lane, l) && state !== 'sent' && 'text-muted-foreground',
        ask && '-mx-0.5 rounded-md bg-warning-soft px-0.5',
      )}
    >
      <div className="flex items-start">
        {next ? (
          <button
            type="button"
            disabled={blocked}
            onClick={() => actions!.step(ticket, l, next)}
            aria-label={`${l.quantity}× ${l.name}: ${KITCHEN_STATE_LABEL[state]}. Tap when ${next.to === 'ready' ? 'ready' : 'preparing'}`}
            className={cn(
              box,
              'transition-colors hover:bg-muted disabled:hover:bg-transparent',
              focus,
            )}
          >
            {text}
          </button>
        ) : (
          <div className={box}>{text}</div>
        )}
        {undo || next ? (
          <div className="-mr-0.75 flex shrink-0">
            {undo ? (
              <button
                type="button"
                disabled={blocked}
                onClick={() => actions!.step(ticket, l, undo)}
                aria-label={`Undo ${KITCHEN_STATE_LABEL[state].toLowerCase()}: ${l.name}`}
                title="Undo"
                className={side}
              >
                <span className={face}>
                  <Undo2 aria-hidden />
                </span>
              </button>
            ) : null}
            {next ? (
              <button
                type="button"
                disabled={blocked}
                onClick={() => onCantMake(ticket, l)}
                aria-label={`Can’t make this: ${l.name}`}
                title="Can’t make this"
                className={side}
              >
                <span className={cn(face, 'group-hover/side:text-danger')}>
                  <X aria-hidden />
                </span>
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      {ask ? (
        <div className="flex flex-wrap items-center justify-between gap-1 pb-0.5">
          <span className={cn('font-semibold text-warning', small)}>
            Can’t make: {ask.reason}. Waiting for the waiter
          </span>
          {actions ? (
            <button
              type="button"
              disabled={blocked}
              onClick={() => actions.withdraw(ticket, l, ask.id)}
              aria-label={`We can make it: ${l.name}`}
              className={cn(
                'h-6 shrink-0 rounded-md bg-surface px-1.5 text-body font-semibold text-foreground hover:bg-muted disabled:opacity-40',
                focus,
              )}
            >
              We can make it
            </button>
          ) : null}
        </div>
      ) : last?.status === 'kept' && !l.kitchen?.readyAt && !isVoid ? (
        <p className={cn('pb-0.5 font-semibold text-info', small)}>
          {last.answeredByName ?? 'The waiter'}: keep it, please make it
        </p>
      ) : null}
    </li>
  );
}

export function TicketCard({
  ticket,
  lane,
  /** From an earlier trading day: the day it is of, instead of a timer. */
  day,
  courseNames,
  stations,
  now,
  cutOff,
  actions,
  onCantMake,
  tap,
  title,
  compact,
}: { ticket: KitchenTicket; lane: Lane; day: string | null } & CardContext) {
  const seconds = elapsedSeconds(ticket, now);
  const tone = day ? TONE.older : TONE[ticketTone(seconds)];
  const name = ticketTitle(ticket);
  const stuck = lane === 'cooking' && leftToMake(ticket).length === 0;
  const { waiting, problem } = tap(ticket.id);
  const time = formatElapsed(seconds);
  const number = `#${ticket.orderNumber}`;
  const clock = cn('font-semibold tabular-nums', compact ? 'text-title' : 'text-[28px]/[32px]');
  const station = stations.find((s) => s.id === ticket.stationId)?.name ?? 'No station';
  return (
    <article
      aria-label={`Ticket ${name}`}
      className="shrink-0 overflow-hidden rounded-xl border bg-surface"
    >
      <header className={cn('flex items-center justify-between gap-2 px-1.5 py-1', tone.header)}>
        <div className={cn('flex min-w-0 flex-col', !compact && 'gap-0.5')}>
          <h4 className={cn('truncate font-semibold', compact ? 'text-body-lg' : 'text-title-sm')}>
            {title ? title(ticket, name) : name}
          </h4>
          <p className={cn('truncate text-caption', ticket.online && 'font-semibold text-info')}>
            {ticket.online ? (
              <span aria-hidden className="mr-0.5 inline-block size-1 rounded-full bg-info" />
            ) : null}
            {ticketSubtitle(ticket)}
          </p>
          {compact ? (
            <p className="truncate text-caption text-muted-foreground">
              {name.includes(number) ? station : `${number} · ${station}`}
            </p>
          ) : null}
        </div>
        <div className={cn('flex shrink-0 flex-col items-end', tone.timer)}>
          {day ? (
            <span className={clock}>{day}</span>
          ) : (
            <time
              aria-label={lane === 'finish' ? `Took ${time}` : `Waiting ${time}`}
              className={clock}
            >
              {time}
            </time>
          )}
          {tone.word ? <span className="text-caption uppercase">{tone.word}</span> : null}
        </div>
      </header>
      <div className="flex flex-col gap-0.5 px-1.5 py-1">
        {byCourse(ticket.lines).map(([course, lines]) => (
          <section key={course}>
            <h5 className="text-caption uppercase text-muted-foreground">
              {courseName(courseNames, course)}
            </h5>
            <ul>
              {lines.map((l) => (
                <ItemRow
                  key={l.id}
                  ticket={ticket}
                  line={l}
                  lane={lane}
                  blocked={cutOff || waiting}
                  actions={actions}
                  onCantMake={onCantMake}
                  compact={compact}
                />
              ))}
            </ul>
          </section>
        ))}
      </div>
      {actions ? (
        <div className="px-1.5 pb-1">
          <button
            type="button"
            disabled={cutOff || stuck || waiting}
            onClick={() => actions.move(ticket, lane)}
            aria-label={
              waiting
                ? `Sending to the kitchen: ${name}`
                : stuck
                  ? undefined
                  : `${LANE[lane].button}: ${name}`
            }
            className={cn(
              'w-full rounded-md font-medium transition-colors disabled:opacity-60',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground',
              compact ? 'h-4.5 text-body' : 'h-7 text-body-lg',
              stuck || waiting ? 'bg-muted text-foreground' : LANE[lane].action,
            )}
          >
            {waiting
              ? 'Sending to the kitchen…'
              : stuck
                ? 'Waiting for the waiter'
                : LANE[lane].button}
          </button>
        </div>
      ) : null}
      {problem ? (
        <p role="alert" className="px-1.5 pb-1 text-body-sm font-medium text-danger">
          {problem}
        </p>
      ) : null}
    </article>
  );
}
