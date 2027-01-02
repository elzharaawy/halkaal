import type { HqKitchenBoard } from '@tably/domain';
import { Button } from '@tably/ui';
import { KitchenView, StationChips, stationChips } from '@tably/ui/kitchen';
import { Monitor } from 'lucide-react';
import { Link } from 'react-router';
import {
  KitchenHeader,
  KitchenNotice,
  orderTitle,
  useHqKitchen,
  useStation,
} from '../components/hq-kitchen';
import { loadKitchenBoard } from '../lib/hq-kitchen.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/kitchen-orders';

export const meta: Route.MetaFunction = () => [{ title: 'Kitchen orders · Tably HQ' }];
export const handle: PageHandle = { section: 'Kitchen', title: 'Kitchen orders' };

export const loader = ({ request, context }: Route.LoaderArgs) =>
  loadKitchenBoard(request, context);

/** The kitchen screen's tickets in its three steps, as a compact list for a manager. */
function Orders({ loaded }: { loaded: HqKitchenBoard }) {
  const { kitchen, board, closed, ...view } = useHqKitchen(loaded);
  const [station, open] = useStation(board.stations);
  return (
    <div className="flex flex-col gap-2">
      <KitchenHeader
        title="Kitchen orders"
        description="The tickets of your kitchen screen, in its three steps. Oldest first."
        place={board.location}
      >
        <Button asChild variant="outline">
          <Link to="/kitchen/display">
            <Monitor aria-hidden /> Open kitchen display
          </Link>
        </Button>
      </KitchenHeader>
      <StationChips chips={stationChips(board, station)} open={station} onOpen={open} />
      <KitchenNotice text={closed} />
      <KitchenView
        kitchen={kitchen}
        station={station}
        onStation={open}
        frame="page"
        compact
        cutOff={view.cutOff}
        readOnly={view.readOnly}
        tap={view.tap}
        title={orderTitle}
      />
    </div>
  );
}

export default function KitchenOrdersPage({ loaderData }: Route.ComponentProps) {
  return <Orders key={loaderData.board.location.id} loaded={loaderData.board} />;
}
