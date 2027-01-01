import {
  courseName,
  KITCHEN_STATE_LABEL,
  kitchenStateOf,
  nextStep,
  openAskOf,
  undoStep,
  type KitchenLine,
  type KitchenStep,
  type KitchenTicket,
} from '@tably/domain';
import { Badge, cn, kitchenStateTone } from '@tably/ui';
import { Undo2, X } from 'lucide-react';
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

export interface ItemActions {
  onStep: (line: KitchenLine, step: KitchenStep) => void;
  /** "Can't make this": opens its dialog. */
  onCantMake: (line: KitchenLine) => void;
  /** It can be made after all. */
  onCanMake: (line: KitchenLine, askId: string) => void;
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
  line: l,
  lane,
  cutOff,
  onStep,
  onCantMake,
  onCanMake,
}: { line: KitchenLine; lane: Lane; cutOff: boolean } & ItemActions) {
  const isVoid = l.status === 'void';
  const { state } = kitchenStateOf(l);
  const ask = openAskOf(l);
  const last = l.kitchen?.ask;
  const next = isVoid || ask ? null : nextStep(state);
  const undo = isVoid || ask ? null : undoStep(l);
  const text = (
    <>
      <span className={cn('text-body font-medium tabular-nums', !isVoid && 'text-primary')}>
        {l.quantity}×
      </span>
      <span className="flex flex-wrap items-center gap-x-1 gap-y-0.5">
        <span className="text-title-sm font-semibold">
          {l.name}
          {isVoid ? <span className="sr-only"> (void)</span> : null}
        </span>
        {standsOut(lane, l) ? (
          <Badge tone={kitchenStateTone[state]}>{KITCHEN_STATE_LABEL[state]}</Badge>
        ) : null}
      </span>
      {l.modifiers.map((m) => (
        <span key={m} className="col-start-2 text-body text-muted-foreground">
          + {m}
        </span>
      ))}
      {l.seat !== null ? (
        <span className="col-start-2 text-body text-muted-foreground">Seat {l.seat}</span>
      ) : null}
      {l.note ? (
        isAlertNote(l.note) ? (
          <span className="col-start-2 text-body font-bold uppercase text-danger">! {l.note}</span>
        ) : (
          <span className="col-start-2 text-body">{l.note}</span>
        )
      ) : null}
    </>
  );
  const box =
    'grid min-h-6 min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)] content-center items-baseline gap-x-1 rounded-md py-0.5 text-left';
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
            disabled={cutOff}
            onClick={() => onStep(l, next)}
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
        <div className="-mr-0.75 flex shrink-0">
          {undo ? (
            <button
              type="button"
              disabled={cutOff}
              onClick={() => onStep(l, undo)}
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
              disabled={cutOff}
              onClick={() => onCantMake(l)}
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
      </div>
      {ask ? (
        <div className="flex flex-wrap items-center justify-between gap-1 pb-0.5">
          <span className="text-body font-semibold text-warning">
            Can’t make: {ask.reason}. Waiting for the waiter
          </span>
          <button
            type="button"
            disabled={cutOff}
            onClick={() => onCanMake(l, ask.id)}
            aria-label={`We can make it: ${l.name}`}
            className={cn(
              'h-6 shrink-0 rounded-md bg-surface px-1.5 text-body font-semibold text-foreground hover:bg-muted disabled:opacity-40',
              focus,
            )}
          >
            We can make it
          </button>
        </div>
      ) : last?.status === 'kept' && !l.kitchen?.readyAt && !isVoid ? (
        <p className="pb-0.5 text-body font-semibold text-info">
          {last.answeredByName ?? 'The waiter'}: keep it, please make it
        </p>
      ) : null}
    </li>
  );
}

export function TicketCard({
  ticket,
  lane,
  courseNames,
  now,
  cutOff,
  onAction,
  ...actions
}: {
  ticket: KitchenTicket;
  lane: Lane;
  courseNames: readonly string[];
  now: number;
  /** No connection: the last known state, and nothing to tap. */
  cutOff: boolean;
  /** The lane's own button: start, finish or bump all of it. */
  onAction: () => void;
} & ItemActions) {
  const seconds = elapsedSeconds(ticket, now);
  const tone = TONE[ticketTone(seconds)];
  const title = ticketTitle(ticket);
  const stuck = lane === 'cooking' && leftToMake(ticket).length === 0;
  const time = formatElapsed(seconds);
  return (
    <article
      aria-label={`Ticket ${title}`}
      className="shrink-0 overflow-hidden rounded-xl border bg-surface"
    >
      <header className={cn('flex items-center justify-between gap-2 px-1.5 py-1', tone.header)}>
        <div className="flex min-w-0 flex-col gap-0.5">
          <h4 className="truncate text-title-sm font-semibold">{title}</h4>
          <p className={cn('truncate text-caption', ticket.online && 'font-semibold text-info')}>
            {ticket.online ? (
              <span aria-hidden className="mr-0.5 inline-block size-1 rounded-full bg-info" />
            ) : null}
            {ticketSubtitle(ticket)}
          </p>
        </div>
        <div className={cn('flex shrink-0 flex-col items-end', tone.timer)}>
          <time
            aria-label={lane === 'finish' ? `Took ${time}` : `Waiting ${time}`}
            className="text-[28px]/[32px] font-semibold tabular-nums"
          >
            {time}
          </time>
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
                <ItemRow key={l.id} line={l} lane={lane} cutOff={cutOff} {...actions} />
              ))}
            </ul>
          </section>
        ))}
      </div>
      <div className="px-1.5 pb-1">
        <button
          type="button"
          disabled={cutOff || stuck}
          onClick={onAction}
          aria-label={stuck ? undefined : `${LANE[lane].button}: ${title}`}
          className={cn(
            'h-7 w-full rounded-md text-body-lg font-medium transition-colors disabled:opacity-60',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground',
            stuck ? 'bg-muted text-foreground' : LANE[lane].action,
          )}
        >
          {stuck ? 'Waiting for the waiter' : LANE[lane].button}
        </button>
      </div>
    </article>
  );
}
