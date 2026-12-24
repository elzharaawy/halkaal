import type { ItemAvailability } from '@tably/domain';
import {
  Button,
  Input,
  SegmentedControl,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { useEffect, useState } from 'react';
import { useFetcher, useRevalidator } from 'react-router';
import { FormError, MenuTabs, PageHeader, fail, type ActionResult } from '../components/bits';
import { VenueLinkNote } from '../components/venue-link';
import { apiOrThrow } from '../lib/api.server';
import { send, text } from '../lib/bank.server';
import { loadVenue } from '../lib/venue.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/menu-availability';

export const meta: Route.MetaFunction = () => [{ title: 'Item availability · Tably HQ' }];

export const handle: PageHandle = { section: 'Menus', title: 'Item availability' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const venue = await loadVenue(request, context);
  const { items, link } = await apiOrThrow<ItemAvailability>(
    context,
    `/locations/${venue.id}/item-availability`,
  );
  return { venue, items, link };
}

const ID = /^[0-9a-f-]{36}$/;

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const [locationId, itemId] = [text(form, 'locationId'), text(form, 'itemId')];
  if (!ID.test(locationId) || !ID.test(itemId)) return fail('Something went wrong');
  return send(
    context,
    `/locations/${locationId}/items/${itemId}/availability`,
    { isAvailable: text(form, 'isAvailable') === 'true' },
    'PUT',
  );
}

type Item = ItemAvailability['items'][number];
type Show = 'all' | 'out' | 'on';

function when(iso: string, timeZone: string) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(iso));
}

/** Mark items sold out at one location, or back on sale: the till, the kitchen screens and the storefront follow. */
export default function MenuAvailability({ loaderData }: Route.ComponentProps) {
  const { venue, items, link } = loaderData;
  const [query, setQuery] = useState('');
  const [show, setShow] = useState<Show>('all');
  // The kitchen marks items too: keep up with it.
  const { revalidate } = useRevalidator();
  useEffect(() => {
    const timer = window.setInterval(() => void revalidate(), 15_000);
    return () => window.clearInterval(timer);
  }, [revalidate]);

  const q = query.trim().toLowerCase();
  const out = items.filter((i) => !i.isAvailable).length;
  const shown = items.filter(
    (i) =>
      (show === 'all' || i.isAvailable === (show === 'on')) &&
      (!q || i.name.toLowerCase().includes(q) || i.categoryName.toLowerCase().includes(q)),
  );
  return (
    <>
      <PageHeader
        description={`What is sold out at ${venue.name}. A sold-out item cannot be ordered at the till or online.`}
      />
      <MenuTabs />
      <VenueLinkNote link={link} what="Changes" />
      <div className="flex flex-wrap items-center gap-1.5">
        <Input
          type="search"
          aria-label="Search items"
          placeholder="Search items"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="w-32 max-sm:w-full"
        />
        <SegmentedControl<Show>
          label="Show"
          value={show}
          onChange={setShow}
          options={[
            { value: 'all', label: `All (${items.length})` },
            { value: 'out', label: `Sold out (${out})` },
            { value: 'on', label: `On sale (${items.length - out})` },
          ]}
        />
      </div>
      <Table aria-label="Items">
        <TableHeader>
          <TableRow>
            <TableHead>Item</TableHead>
            <TableHead>Category</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Last changed</TableHead>
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {shown.length === 0 ? (
            <TableRow>
              <TableCell colSpan={5} className="text-muted-foreground">
                {items.length === 0
                  ? 'No menu items yet.'
                  : show === 'out' && !q
                    ? 'Nothing is sold out.'
                    : 'No items match.'}
              </TableCell>
            </TableRow>
          ) : (
            shown.map((i) => (
              <ItemRow key={i.id} item={i} locationId={venue.id} timeZone={venue.timezone} />
            ))
          )}
        </TableBody>
      </Table>
    </>
  );
}

function ItemRow({
  item: i,
  locationId,
  timeZone,
}: {
  item: Item;
  locationId: string;
  timeZone: string;
}) {
  const fetcher = useFetcher<typeof action>();
  const busy = fetcher.state !== 'idle';
  return (
    <TableRow data-testid="availability-row">
      <TableCell>
        <span className="block font-medium">{i.name}</span>
        {i.online ? null : (
          <span className="text-body-sm text-muted-foreground">Not on the storefront</span>
        )}
      </TableCell>
      <TableCell>{i.categoryName}</TableCell>
      <TableCell>
        <StatusPill tone={i.isAvailable ? 'success' : 'danger'}>
          {i.isAvailable ? 'On sale' : 'Sold out'}
        </StatusPill>
      </TableCell>
      <TableCell className="tabular-nums text-muted-foreground">
        {i.changedAt ? when(i.changedAt, timeZone) : '—'}
      </TableCell>
      <TableCell className="text-right">
        <fetcher.Form method="post">
          <input type="hidden" name="locationId" value={locationId} />
          <input type="hidden" name="itemId" value={i.id} />
          <input type="hidden" name="isAvailable" value={String(!i.isAvailable)} />
          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={busy}
            aria-label={i.isAvailable ? `Mark ${i.name} sold out` : `Put ${i.name} back on sale`}
          >
            {i.isAvailable ? 'Mark sold out' : 'Back on sale'}
          </Button>
        </fetcher.Form>
        {fetcher.data && !fetcher.data.ok ? <FormError message={fetcher.data.error} /> : null}
      </TableCell>
    </TableRow>
  );
}
