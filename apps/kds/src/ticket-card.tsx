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
import { Ban, Undo2 } from 'lucide-react';
import {
  byCourse,
  elapsedSeconds,
  formatElapsed,
  isAlertNote,
  leftToMake,
  ticketSubtitle,
  ticketTitle,
  ticketTone,
  waitsForWaiter,
} from './board';
import { TONE } from './tones';

export interface ItemActions {
  onStep: (line: KitchenLine, step: KitchenStep) => void;
  /** "Can't make this": opens its dialog. */
  onCantMake: (line: KitchenLine) => void;
  /** It can be made after all. */
  onCanMake: (line: KitchenLine, askId: string) => void;
}

const focus =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary';
const side = cn(
  'flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40 [&_svg]:size-2.5',
  focus,
);

/** One item: the row is the button for its next step; beside it the way back, and "Can't make this". */
function ItemRow({
  line: l,
  cutOff,
  onStep,
  onCantMake,
  onCanMake,
}: { line: KitchenLine; cutOff: boolean } & ItemActions) {
  const isVoid = l.status === 'void';
  const { state } = kitchenStateOf(l);
  const ask = openAskOf(l);
  const last = l.kitchen?.ask;
  const next = isVoid || ask ? null : nextStep(state);
  const undo = isVoid || ask ? null : undoStep(l);
  const text = (
    <>
      <span className="font-semibold tabular-nums">{l.quantity}×</span>
      <span className="font-semibold">
        {l.name}
        {isVoid ? <span className="sr-only"> (void)</span> : null}
      </span>
      {!isVoid && state !== 'sent' ? (
        <Badge tone={kitchenStateTone[state]} className="col-start-2 justify-self-start">
          {KITCHEN_STATE_LABEL[state]}
        </Badge>
      ) : null}
      {l.seat !== null ? (
        <span className="col-start-2 text-body text-muted-foreground">Seat {l.seat}</span>
      ) : null}
      {l.modifiers.map((m) => (
        <span key={m} className="col-start-2 text-body text-muted-foreground">
          + {m}
        </span>
      ))}
      {l.note ? (
        isAlertNote(l.note) ? (
          <span className="col-start-2 text-body font-bold uppercase text-danger">! {l.note}</span>
        ) : (
          <span className="col-start-2 text-body text-muted-foreground">{l.note}</span>
        )
      ) : null}
    </>
  );
  const box =
    'grid min-h-6 flex-1 grid-cols-[40px_1fr] content-center rounded-md py-0.5 text-left text-title-sm';
  return (
    <li
      className={cn(
        '-mx-1 rounded-md px-1',
        isVoid && 'text-muted-foreground line-through',
        state === 'preparing' && !isVoid && 'bg-primary-soft',
        (state === 'ready' || state === 'served') && !isVoid && 'text-muted-foreground',
        ask && 'bg-warning-soft',
      )}
    >
      <div className="flex items-center gap-0.5">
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
        {undo ? (
          <button
            type="button"
            disabled={cutOff}
            onClick={() => onStep(l, undo)}
            aria-label={`Undo ${KITCHEN_STATE_LABEL[state].toLowerCase()}: ${l.name}`}
            title="Undo"
            className={side}
          >
            <Undo2 aria-hidden />
          </button>
        ) : null}
        {next ? (
          <button
            type="button"
            disabled={cutOff}
            onClick={() => onCantMake(l)}
            aria-label={`Can’t make this: ${l.name}`}
            title="Can’t make this"
            className={cn(side, 'hover:text-danger')}
          >
            <Ban aria-hidden />
          </button>
        ) : null}
      </div>
      {ask ? (
        <div className="flex items-center justify-between gap-1 pb-0.5 pl-5">
          <span className="text-body font-semibold text-warning">
            Can’t make: {ask.reason}. Waiting for the waiter
          </span>
          <button
            type="button"
            disabled={cutOff}
            onClick={() => onCanMake(l, ask.id)}
            aria-label={`We can make it: ${l.name}`}
            className={cn(
              'h-5 shrink-0 rounded-md bg-surface px-1 text-body font-semibold text-foreground hover:bg-muted disabled:opacity-40',
              focus,
            )}
          >
            We can make it
          </button>
        </div>
      ) : last?.status === 'kept' && !l.kitchen?.readyAt && !isVoid ? (
        <p className="pb-0.5 pl-5 text-body font-semibold text-info">
          {last.answeredByName ?? 'The waiter'}: keep it, please make it
        </p>
      ) : null}
    </li>
  );
}

export function TicketCard({
  ticket,
  courseNames,
  now,
  busy,
  cutOff,
  onBump,
  ...actions
}: {
  ticket: KitchenTicket;
  courseNames: readonly string[];
  now: number;
  busy: boolean;
  /** No connection: the last known state, and nothing to tap. */
  cutOff: boolean;
  onBump: () => void;
} & ItemActions) {
  const seconds = elapsedSeconds(ticket, now);
  const tone = TONE[ticketTone(seconds)];
  const title = ticketTitle(ticket);
  const nothingLeft = leftToMake(ticket).length === 0;
  return (
    <article
      aria-label={`Ticket ${title}`}
      className={cn('flex flex-col overflow-hidden rounded-lg border-2 bg-surface', tone.card)}
    >
      <header className={cn('flex items-start justify-between gap-2 px-2 py-1.5', tone.header)}>
        <div className="min-w-0">
          <h2 className="truncate text-title font-bold">{title}</h2>
          <p
            className={cn(
              'truncate text-body',
              ticket.online ? 'font-semibold text-info' : 'text-muted-foreground',
            )}
          >
            {ticket.online ? (
              <span aria-hidden className="mr-0.5 inline-block size-1 rounded-full bg-info" />
            ) : null}
            {ticketSubtitle(ticket)}
          </p>
        </div>
        <time
          aria-label={`Waiting ${formatElapsed(seconds)}`}
          className={cn('text-display font-bold tabular-nums', tone.timer)}
        >
          {formatElapsed(seconds)}
        </time>
      </header>
      <div className="flex flex-col gap-1 px-2 py-1.5">
        {byCourse(ticket.lines).map(([course, lines]) => (
          <section key={course} className="flex flex-col gap-0.5">
            <h3 className="text-caption font-semibold uppercase text-muted-foreground">
              {courseName(courseNames, course)}
            </h3>
            <ul className="flex flex-col gap-0.5">
              {lines.map((l) => (
                <ItemRow key={l.id} line={l} cutOff={cutOff} {...actions} />
              ))}
            </ul>
          </section>
        ))}
      </div>
      <button
        type="button"
        disabled={busy || cutOff || nothingLeft}
        onClick={onBump}
        aria-label={`Bump ${title}`}
        className={cn(
          'mt-auto h-8 text-title-sm font-semibold text-on-primary transition-colors disabled:opacity-60',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground',
          tone.bump,
        )}
      >
        {nothingLeft && waitsForWaiter(ticket) ? 'Waiting for the waiter' : 'Bump'}
      </button>
    </article>
  );
}
