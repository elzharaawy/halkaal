import { STOCK_CATEGORIES, type StockCountSummary } from '@tably/domain';
import {
  Button,
  Modal,
  ModalClose,
  ModalContent,
  ModalFooter,
  ModalTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { ClipboardList } from 'lucide-react';
import { Link, redirect, useFetcher } from 'react-router';
import { useState } from 'react';
import {
  Field,
  FormError,
  InventoryTabs,
  PageHeader,
  fail,
  usePermissions,
  type ActionResult,
} from '../components/bits';
import { useClockOf } from '../components/location-clock';
import { PlaceField, type PlaceChoice } from '../components/storage-places';
import { api, apiOrThrow } from '../lib/api.server';
import { loadInventoryContext, loadPlaces } from '../lib/inventory.server';
import { formatMoney } from '../lib/money';
import { CATEGORY_LABEL } from '../lib/quantity';
import { dayLabel } from '../lib/timesheets';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/counts';

export const meta: Route.MetaFunction = () => [{ title: 'Stock counts · Tably HQ' }];

export const handle: PageHandle = { section: 'Inventory', title: 'Counts' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const data = await loadInventoryContext(request, context);
  const { counts } = await apiOrThrow<{ counts: StockCountSummary[] }>(
    context,
    `/locations/${data.locationId}/stock-counts`,
  );
  const areas = [
    ...new Set(data.items.filter((i) => i.isActive && i.area).map((i) => i.area!)),
  ].sort((a, b) => a.localeCompare(b));
  return {
    locationId: data.locationId,
    locationName: data.locationName,
    counts,
    areas,
    places: (await loadPlaces(context, data))?.places ?? [],
  };
}

export async function action({
  request,
  context,
}: Route.ActionArgs): Promise<ActionResult | Response> {
  const form = await request.formData();
  const locationId = String(form.get('locationId') ?? '');
  const scope = String(form.get('scope') ?? '');
  const body =
    form.get('kind') === 'regular'
      ? {
          kind: 'regular',
          placeId: String(form.get('placeId') ?? '') || null,
          area: scope.startsWith('area:') ? scope.slice(5) : null,
          category: scope.startsWith('category:') ? scope.slice(9) : null,
        }
      : { kind: 'first' };
  const result = await api<{ id: string }>(context, `/locations/${locationId}/stock-counts`, {
    method: 'POST',
    body,
  });
  if (!result.ok) return fail(result.error?.message ?? 'Something went wrong');
  return redirect(`/inventory/counts/${result.data.id}`);
}

const KIND = { first: 'Opening stock', regular: 'Count' } as const;
const countName = (c: StockCountSummary) =>
  c.kind === 'first'
    ? KIND.first
    : c.closingDay
      ? `Closing of ${dayLabel(c.closingDay)}`
      : `Count${c.scopeArea ? ` · ${c.scopeArea}` : c.scopeCategory ? ` · ${CATEGORY_LABEL[c.scopeCategory]}` : ''}`;

function StartCount({
  locationId,
  areas,
  places,
}: {
  locationId: string;
  areas: string[];
  places: PlaceChoice[];
}) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useState(false);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button>
          <ClipboardList aria-hidden /> Start count
        </Button>
      </ModalTrigger>
      <ModalContent
        title="Start a stock count"
        description="A blind count: what the system expects stays hidden until the count is submitted."
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="locationId" value={locationId} />
          <input type="hidden" name="kind" value="regular" />
          <PlaceField
            places={places}
            id="count-place"
            label="Place"
            hint="Where deliveries arrive, every stock item is asked for. Elsewhere, what was ever there; you can add others while counting."
          />
          <Field label="What to count" htmlFor="count-scope">
            <Select name="scope" defaultValue="all">
              <SelectTrigger id="count-scope">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Everything there</SelectItem>
                {areas.map((a) => (
                  <SelectItem key={a} value={`area:${a}`}>
                    {a}
                  </SelectItem>
                ))}
                {STOCK_CATEGORIES.map((c) => (
                  <SelectItem key={c} value={`category:${c}`}>
                    All {CATEGORY_LABEL[c].toLowerCase()}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <FormError
            message={
              fetcher.data && 'ok' in fetcher.data && !fetcher.data.ok ? fetcher.data.error : null
            }
          />
          <ModalFooter>
            <ModalClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={fetcher.state !== 'idle'}>
              Start counting
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

export default function Counts({ loaderData }: Route.ComponentProps) {
  const { locationId, locationName, counts, areas, places } = loaderData;
  const clock = useClockOf()(locationId);
  const canCount = usePermissions().includes('inventory:count');
  const fetcher = useFetcher<typeof action>();
  const firstDone = counts.some((c) => c.kind === 'first' && c.status === 'posted');
  const inProgress = counts.find((c) => c.kind === 'first' && c.status !== 'posted');
  const regularOpen = counts.filter(
    (c) => c.kind === 'regular' && (c.status === 'open' || c.status === 'counted'),
  );
  // One count can be open per place: a new one is for a place that is not being counted.
  const counting = new Set(regularOpen.map((c) => c.placeId));
  const free = places.filter((p) => p.isActive && !counting.has(p.id));
  const severalPlaces = places.length > 1;
  return (
    <>
      <PageHeader
        description={`Stock counts at ${locationName}. The first count is the opening stock: what is on the shelves at go-live, and what it cost.`}
        actions={
          canCount && !firstDone && !inProgress ? (
            <fetcher.Form method="post">
              <input type="hidden" name="locationId" value={locationId} />
              <Button type="submit" disabled={fetcher.state !== 'idle'}>
                <ClipboardList aria-hidden /> Start opening stock count
              </Button>
            </fetcher.Form>
          ) : inProgress ? (
            <Button asChild>
              <Link to={`/inventory/counts/${inProgress.id}`}>Continue opening stock count</Link>
            </Button>
          ) : firstDone ? (
            <>
              {regularOpen.length === 1 ? (
                <Button asChild variant={free.length > 0 && canCount ? 'outline' : 'primary'}>
                  <Link to={`/inventory/counts/${regularOpen[0]!.id}`}>
                    {regularOpen[0]!.status === 'counted'
                      ? 'Review the count'
                      : 'Continue the count'}
                  </Link>
                </Button>
              ) : null}
              {free.length > 0 && canCount ? (
                <StartCount
                  key={free.map((p) => p.id).join()}
                  locationId={locationId}
                  areas={areas}
                  places={free}
                />
              ) : null}
            </>
          ) : undefined
        }
      />
      <InventoryTabs />
      <FormError
        message={
          fetcher.data && 'ok' in fetcher.data && !fetcher.data.ok ? fetcher.data.error : null
        }
      />
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Count</TableHead>
            {severalPlaces ? <TableHead>Place</TableHead> : null}
            <TableHead>Started</TableHead>
            <TableHead>By</TableHead>
            <TableHead className="text-right">Items</TableHead>
            <TableHead className="text-right">Value</TableHead>
            <TableHead>Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {counts.length === 0 ? (
            <TableRow>
              <TableCell colSpan={7} className="text-center text-muted-foreground">
                No counts yet. Start with the opening stock count.
              </TableCell>
            </TableRow>
          ) : null}
          {counts.map((c) => (
            <TableRow key={c.id}>
              <TableCell className="font-medium">
                <Link to={`/inventory/counts/${c.id}`} className="hover:underline">
                  {countName(c)}
                </Link>
              </TableCell>
              {severalPlaces ? <TableCell>{c.placeName ?? 'Whole venue'}</TableCell> : null}
              <TableCell>{clock.date(c.startedAt)}</TableCell>
              <TableCell>{c.postedByName ?? c.startedByName ?? '—'}</TableCell>
              <TableCell className="text-right tabular-nums">{c.lineCount}</TableCell>
              <TableCell className="text-right tabular-nums">
                {c.kind === 'regular' && c.status !== 'posted'
                  ? '—'
                  : formatMoney(c.totalValueMinor)}
              </TableCell>
              <TableCell>
                {c.status === 'posted' ? (
                  <StatusPill tone="success">Posted {c.entryDate}</StatusPill>
                ) : c.status === 'cancelled' ? (
                  <StatusPill tone="neutral">Cancelled</StatusPill>
                ) : c.status === 'counted' ? (
                  <StatusPill tone="info">To review</StatusPill>
                ) : (
                  <StatusPill tone="warning">In progress</StatusPill>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </>
  );
}
