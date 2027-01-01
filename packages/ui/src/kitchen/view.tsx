import type { KitchenLine, KitchenTicket } from '@tably/domain';
import { RotateCcw, X } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../components/button';
import { cn } from '../lib/cn';
import {
  filterTickets,
  onScreen,
  stationChips,
  summary,
  unseenWithoutStation,
  byDay,
  type StationFilter,
} from './board';
import { CantMakeDialog } from './cant-make';
import { EightySixDialog, type KitchenItems } from './eighty-six';
import { Lanes } from './lanes';
import { StartPage } from './stations';
import type { CardContext, TapState } from './ticket-card';
import type { Kitchen } from './use-kitchen';

export interface KitchenViewProps {
  kitchen: Kitchen;
  /** Null: the start page. */
  station: StationFilter | null;
  onStation: (station: StationFilter) => void;
  /** `screen`: it fills the screen and each lane scrolls. `page`: part of a page of HQ, which scrolls. */
  frame: 'screen' | 'page';
  /** Why nothing can be tapped for a moment: said above the board, whose buttons wait. */
  cutOff?: string | null;
  /** Only to look at: no buttons. */
  readOnly?: boolean;
  /** A tap that the venue's Relay was asked to make (HQ). */
  tap?: (ticketId: string | null) => TapState;
  /** For "86 an item"; null for somebody who may not sell out. */
  items?: KitchenItems | null;
  /** HQ's list for a manager (`CardContext`). */
  compact?: boolean;
  title?: CardContext['title'];
}

const NO_TAP: TapState = { waiting: false, problem: null };

/** The kitchen's board: the same for the kitchen screen and for HQ, which keep only what stands around it. */
export function KitchenView({
  kitchen,
  station,
  onStation,
  frame,
  cutOff = null,
  readOnly = false,
  tap: asked = () => NO_TAP,
  items = null,
  compact = false,
  title,
}: KitchenViewProps) {
  const { now, notice, sending } = kitchen;
  const board = kitchen.board!;
  const [cantMake, setCantMake] = useState<{ ticket: KitchenTicket; line: KitchenLine } | null>(
    null,
  );
  const [eightySix, setEightySix] = useState(false);
  const actions = readOnly ? null : kitchen.actions;
  const all = onScreen(board);
  const chips = stationChips(board, station ?? undefined);
  const chosen = chips.find((c) => c.value === station);
  const active = chosen?.value ?? 'all';
  const unseen = station === null ? 0 : unseenWithoutStation(byDay(board, all).today, active);
  const { open, today, over } = summary(board, now);
  const fill = frame === 'screen';
  const recall = asked(null);
  const recalling = recall.waiting || sending.includes(null);
  const said = notice?.text ?? recall.problem;
  return (
    <>
      {cutOff ? (
        <p
          role="alert"
          className={cn(
            'shrink-0 bg-danger-soft px-2 py-1 text-body-lg font-semibold text-danger',
            fill ? 'lg:px-4' : 'rounded-lg',
          )}
        >
          {cutOff}
        </p>
      ) : null}
      {unseen > 0 ? (
        <button
          type="button"
          onClick={() => onStation('none')}
          className={cn(
            'flex min-h-6 shrink-0 items-center justify-between gap-2 bg-warning-soft px-2 text-left text-body-lg font-semibold text-warning',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-warning',
            fill ? 'lg:px-4' : 'rounded-lg',
          )}
        >
          <span role="status">
            {unseen === 1
              ? '1 ticket without a station is waiting'
              : `${unseen} tickets without a station are waiting`}
          </span>
          <span>Show</span>
        </button>
      ) : null}

      {station === null ? (
        <StartPage board={board} now={now} onOpen={onStation} />
      ) : (
        <div
          className={cn(
            fill &&
              'flex min-h-0 flex-1 flex-col gap-3 px-2 pt-3 lg:px-4 [@media(max-height:820px)]:gap-1 [@media(max-height:820px)]:pt-1.5',
          )}
        >
          {fill ? (
            <div className="flex flex-col gap-0.5">
              <h1 className="truncate text-[32px]/[40px] font-bold [@media(max-height:820px)]:text-display">
                {active === 'all' ? 'All stations' : chosen?.label}
              </h1>
              <p className="text-body text-muted-foreground [@media(max-height:820px)]:hidden">
                Track open tickets and bump orders when they’re ready.
              </p>
            </div>
          ) : null}
          <Lanes
            board={board}
            shown={filterTickets(all, active)}
            fill={fill}
            courseNames={board.courseNames}
            stations={board.stations}
            now={now}
            cutOff={cutOff !== null}
            actions={actions}
            onCantMake={(ticket, line) => setCantMake({ ticket, line })}
            tap={(id) => {
              const state = asked(id);
              // Where the board cannot show a tap before it was made, the ticket says that it is on its way.
              return {
                ...state,
                waiting: state.waiting || (!kitchen.atOnce && sending.includes(id)),
              };
            }}
            title={title}
            compact={compact}
          />
        </div>
      )}

      <footer
        className={cn(
          'flex min-h-10 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 bg-surface px-2 py-1',
          fill
            ? 'border-t lg:px-4'
            : // In view at the page's very edge: below it is the padding of HQ's pages.
              'sticky -bottom-4 z-10 rounded-xl border max-sm:-bottom-2 max-sm:px-1',
        )}
      >
        <p
          className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-body text-muted-foreground"
          role="status"
        >
          {said ? (
            <span className="text-body-lg text-foreground">{said}</span>
          ) : (
            <>
              <span className="font-semibold text-foreground">{open}</span>
              <span>{today}</span>
              {over > 0 ? (
                <span className="flex h-4 items-center rounded-md bg-danger-soft px-1 text-caption text-danger">
                  {over} over target
                </span>
              ) : null}
            </>
          )}
        </p>
        {actions || items ? (
          <div className="flex flex-wrap gap-1.5">
            {actions ? (
              <Button
                variant="secondary"
                size="touch"
                className="border"
                // Sent twice it would bring back two.
                disabled={cutOff !== null || recalling}
                onClick={actions.recall}
              >
                <RotateCcw aria-hidden />{' '}
                {recall.waiting ? 'Sending to the kitchen…' : 'Recall last bumped'}
              </Button>
            ) : null}
            {items ? (
              <Button
                size="touch"
                disabled={cutOff !== null}
                className="bg-danger-soft text-danger hover:bg-danger-soft/80"
                onClick={() => setEightySix(true)}
              >
                <X aria-hidden /> 86 an item
              </Button>
            ) : null}
          </div>
        ) : null}
      </footer>
      {items ? (
        <EightySixDialog
          open={eightySix}
          onOpenChange={setEightySix}
          items={items}
          says={kitchen.says}
        />
      ) : null}
      <CantMakeDialog
        item={cantMake}
        cutOff={cutOff !== null}
        maySellOut={items !== null}
        onClose={() => setCantMake(null)}
        onAsk={(ticket, line, ask) => kitchen.actions.ask(ticket, line, ask)}
      />
    </>
  );
}
