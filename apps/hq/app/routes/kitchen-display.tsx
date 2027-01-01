import type { HqKitchenBoard } from '@tably/domain';
import { Button, cn, ModalContainer } from '@tably/ui';
import { KitchenView, StationChips, stationChips } from '@tably/ui/kitchen';
import { Maximize, Minimize, SquareKanban } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { useFullScreen } from '../components/full-screen';
import {
  KitchenClock,
  KitchenHeader,
  KitchenNotice,
  orderTitle,
  useHqKitchen,
  useStation,
} from '../components/hq-kitchen';
import { loadKitchenBoard } from '../lib/hq-kitchen.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/kitchen-display';

export const meta: Route.MetaFunction = () => [{ title: 'Kitchen display · Tably HQ' }];
export const handle: PageHandle = { section: 'Kitchen', title: 'Kitchen display' };

export const loader = ({ request, context }: Route.LoaderArgs) =>
  loadKitchenBoard(request, context);

/** The kitchen screen's own board, in HQ. In full screen nothing of HQ is left around it. */
function Display({ loaded }: { loaded: HqKitchenBoard }) {
  const { kitchen, board, now, clock, closed, ...view } = useHqKitchen(loaded);
  const [station, open] = useStation(board.stations);
  const [part, setPart] = useState<HTMLDivElement | null>(null);
  const screen = useFullScreen();
  const full = part !== null && screen.element === part;
  const chips = <StationChips chips={stationChips(board, station)} open={station} onOpen={open} />;
  return (
    <div
      ref={setPart}
      className={cn(
        'flex flex-col',
        // The browser shows this part alone, and gives it no background of its own.
        full ? 'h-dvh bg-background text-foreground' : 'gap-2',
      )}
    >
      <ModalContainer value={full ? part : null}>
        {full ? (
          <header className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b bg-surface px-2 py-1 lg:flex-nowrap lg:px-4">
            <div className="min-w-0 flex-1 lg:flex-none">
              <p className="truncate text-title-sm font-semibold">Kitchen display</p>
              <p className="truncate text-caption text-muted-foreground">
                {board.location.businessName} · {board.location.name}
              </p>
            </div>
            <div className="order-last flex w-full min-w-0 lg:order-none lg:ml-2 lg:w-auto lg:flex-1">
              {chips}
            </div>
            <KitchenClock clock={clock} now={now} />
            <Button variant="outline" size="touch" onClick={() => screen.toggle()}>
              <Minimize aria-hidden /> Exit full screen
            </Button>
          </header>
        ) : (
          <div className="flex flex-col gap-2">
            <KitchenHeader
              title="Kitchen display"
              description="The board of your kitchen screen. A tap here shows there, and the other way round."
              place={board.location}
            >
              <Button asChild variant="outline">
                <Link to="/kitchen/orders">
                  <SquareKanban aria-hidden /> Kitchen orders
                </Link>
              </Button>
              {screen.supported ? (
                <Button onClick={() => screen.toggle(part)}>
                  <Maximize aria-hidden /> Full screen
                </Button>
              ) : null}
            </KitchenHeader>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {chips}
              {/* A phone shows the time itself, and the stations need the room. */}
              <div className="max-sm:hidden">
                <KitchenClock clock={clock} now={now} />
              </div>
            </div>
          </div>
        )}
        <KitchenNotice text={closed} />
        <KitchenView
          kitchen={kitchen}
          station={station}
          onStation={open}
          frame={full ? 'screen' : 'page'}
          cutOff={view.cutOff}
          readOnly={view.readOnly}
          tap={view.tap}
          items={view.items}
          // The order opens beside the page, where nobody in full screen would see it.
          title={full ? undefined : orderTitle}
        />
      </ModalContainer>
    </div>
  );
}

export default function KitchenDisplayPage({ loaderData }: Route.ComponentProps) {
  return <Display key={loaderData.board.location.id} loaded={loaderData.board} />;
}
