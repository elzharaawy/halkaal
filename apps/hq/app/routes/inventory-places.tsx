import {
  formatQuantity,
  storagePlaceChangeText,
  type PlaceMove,
  type StoragePlace,
} from '@tably/domain';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { TriangleAlert } from 'lucide-react';
import {
  fail,
  InventoryTabs,
  PageHeader,
  usePermissions,
  type ActionResult,
} from '../components/bits';
import { useClockOf } from '../components/location-clock';
import {
  MoveStock,
  NewPlace,
  PlaceKindPill,
  PlaceMenu,
  StationPlace,
} from '../components/storage-places';
import { api, apiOrThrow } from '../lib/api.server';
import { loadInventoryContext, loadPlaces } from '../lib/inventory.server';
import { formatMoney } from '../lib/money';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/inventory-places';

export const meta: Route.MetaFunction = () => [{ title: 'Storage places · Tably HQ' }];
export const handle: PageHandle = { section: 'Inventory', title: 'Storage places' };

const MOVES_SHOWN = 10;

export async function loader({ request, context }: Route.LoaderArgs) {
  const data = await loadInventoryContext(request, context);
  const venue = await loadPlaces(context, data);
  const { moves } = venue
    ? await apiOrThrow<{ moves: PlaceMove[] }>(
        context,
        `/locations/${data.locationId}/place-moves?days=30`,
      )
    : { moves: [] };
  return {
    venue,
    moves: moves.slice(0, MOVES_SHOWN),
    locationId: data.locationId,
    locationName: data.locationName,
    counted: data.counted,
    items: data.items,
    levels: data.levels,
  };
}

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const send = async (path: string, method: 'POST' | 'PATCH' | 'PUT', body: object) => {
    const r = await api(context, path, { method, body });
    return r.ok ? ({ ok: true } as const) : fail(r.error?.message ?? 'Something went wrong');
  };
  const at = `/locations/${text(form, 'locationId')}`;
  const place = `/storage-places/${text(form, 'id')}`;
  const named = { name: text(form, 'name'), kind: text(form, 'kind') };
  switch (text(form, 'intent')) {
    case 'add':
      return send(`${at}/storage-places`, 'POST', named);
    case 'edit':
      return send(place, 'PATCH', named);
    case 'archive':
      return send(place, 'PATCH', { isActive: false });
    case 'restore':
      return send(place, 'PATCH', { isActive: true });
    case 'receiving':
      return send(place, 'PATCH', { isReceiving: true });
    case 'sales':
      return send(place, 'PATCH', { isSalesDefault: true });
    case 'station':
      return send(`${at}/station-places`, 'PUT', {
        stationId: text(form, 'stationId'),
        placeId: text(form, 'placeId') || null,
      });
    case 'move':
      return send(`${at}/place-moves`, 'POST', {
        ...(JSON.parse(text(form, 'move') || '{}') as object),
        note: text(form, 'note') || null,
      });
    default:
      return fail('Unknown action');
  }
}

/** What is special about a place, under its name. */
function placeNote(p: StoragePlace, stations: string[]): string {
  const parts = [
    p.isReceiving ? 'Deliveries arrive here' : null,
    stations.length > 0
      ? `${stations.length === 1 ? 'Station' : 'Stations'}: ${stations.join(', ')}`
      : null,
    p.isSalesDefault ? 'Sales without a station take from here' : null,
  ].filter((s): s is string => s !== null);
  return parts.map((s, i) => (i === 0 ? s : s.charAt(0).toLowerCase() + s.slice(1))).join(' · ');
}

export default function Places({ loaderData }: Route.ComponentProps) {
  const { venue, moves, locationId, locationName, counted, items, levels } = loaderData;
  const perms = usePermissions();
  const canEdit = perms.includes('inventory:places');
  const clock = useClockOf()(locationId);
  if (!venue)
    return (
      <div className="grid gap-3">
        <PageHeader description={`${locationName} keeps no stock. Choose a venue.`} />
        <InventoryTabs />
      </div>
    );
  const { places, stations, changes } = venue;
  const total = places.reduce((s, p) => s + p.valueMinor, 0);
  const usual = places.find((p) => p.isSalesDefault)!.name;
  const active = places.filter((p) => p.isActive);
  const shown = [...active, ...places.filter((p) => !p.isActive)];
  return (
    <div className="grid gap-3">
      <PageHeader
        description={`Where stock is inside ${locationName}. Moving it changes no amount in the books.`}
        actions={
          <>
            {canEdit ? <NewPlace locationId={locationId} /> : null}
            {perms.includes('inventory:receive') && counted ? (
              <MoveStock locationId={locationId} places={places} items={items} levels={levels} />
            ) : null}
          </>
        }
      />
      <InventoryTabs />
      <div className="grid items-start gap-2 xl:grid-cols-[1fr_360px]">
        <div className="grid gap-2">
          <Card className="overflow-hidden p-0">
            <Table aria-label="Storage places">
              <TableHeader>
                <TableRow>
                  <TableHead>Place</TableHead>
                  <TableHead>Kind</TableHead>
                  <TableHead className="text-right">Items</TableHead>
                  <TableHead className="text-right">Value</TableHead>
                  <TableHead>
                    <span className="sr-only">Change</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((p) => {
                  const note = placeNote(
                    p,
                    stations.filter((s) => s.placeId === p.id).map((s) => s.name),
                  );
                  return (
                    <TableRow key={p.id}>
                      <TableCell>
                        <span className="flex items-center gap-1 font-medium">
                          {p.name}
                          {p.isActive ? null : <StatusPill>Archived</StatusPill>}
                        </span>
                        {note ? (
                          <span className="block text-body-sm text-muted-foreground">{note}</span>
                        ) : null}
                        {p.below > 0 ? (
                          <span className="block text-body-sm text-danger">
                            {p.below} {p.below === 1 ? 'item' : 'items'} below zero: move or count
                          </span>
                        ) : null}
                      </TableCell>
                      <TableCell>
                        <PlaceKindPill kind={p.kind} />
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{p.items}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatMoney(p.valueMinor)}
                      </TableCell>
                      <TableCell className="w-5 text-right">
                        {canEdit ? <PlaceMenu place={p} /> : null}
                      </TableCell>
                    </TableRow>
                  );
                })}
                <TableRow className="font-semibold">
                  <TableCell colSpan={3}>Total</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(total)}</TableCell>
                  <TableCell />
                </TableRow>
              </TableBody>
            </Table>
          </Card>
          {total !== venue.stockValueMinor ? (
            <p role="alert" className="flex items-center gap-1 text-body text-danger">
              <TriangleAlert className="size-2" aria-hidden /> The places add up to{' '}
              {formatMoney(total)}, the stock value is {formatMoney(venue.stockValueMinor)}. Reload
              the page.
            </p>
          ) : null}
          <Card className="overflow-hidden p-0">
            <CardHeader>
              <CardTitle>Stations</CardTitle>
              <p className="text-body-sm text-muted-foreground">
                A sale takes its ingredients from its station&apos;s place.
              </p>
            </CardHeader>
            <Table aria-label="Stations">
              <TableHeader>
                <TableRow>
                  <TableHead>Station</TableHead>
                  <TableHead>Takes stock from</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {stations.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={2} className="text-muted-foreground">
                      No kitchen stations: every sale takes from {usual}.
                    </TableCell>
                  </TableRow>
                ) : null}
                {stations.map((s) => (
                  <TableRow key={s.id}>
                    <TableCell className="w-1/3">{s.name}</TableCell>
                    <TableCell>
                      <div className="max-w-40">
                        <StationPlace
                          locationId={locationId}
                          station={s}
                          places={places}
                          usual={usual}
                          canEdit={canEdit}
                        />
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        </div>
        <div className="grid gap-2">
          <Card>
            <CardHeader>
              <CardTitle>Latest moves</CardTitle>
            </CardHeader>
            <CardContent>
              {moves.length === 0 ? (
                <p className="text-body text-muted-foreground">
                  Nothing was moved in the last 30 days.
                </p>
              ) : null}
              <ul className="divide-y">
                {moves.map((m) => (
                  <li key={m.id} className="py-1.5 text-body first:pt-0">
                    <span className="block font-medium">
                      {m.fromPlaceName} → {m.toPlaceName}
                    </span>
                    <span className="block">
                      {m.lines
                        .map((l) => `${l.name} ${formatQuantity(l.qtyMilli, l.baseUnit)}`)
                        .join(', ')}
                    </span>
                    {m.note ? <span className="block">{m.note}</span> : null}
                    <span className="block text-body-sm text-muted-foreground">
                      {m.byName} · {clock.dayTime(m.occurredAt)}
                    </span>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>History</CardTitle>
            </CardHeader>
            <CardContent>
              {changes.length === 0 ? (
                <p className="text-body text-muted-foreground">Nothing has been changed yet.</p>
              ) : null}
              <ul className="divide-y">
                {changes.map((c) => (
                  <li key={c.id} className="py-1.5 first:pt-0">
                    <span className="block text-body">{storagePlaceChangeText(c)}</span>
                    <span className="block text-body-sm text-muted-foreground">
                      {c.byName} · {clock.dayTime(c.at)}
                    </span>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
