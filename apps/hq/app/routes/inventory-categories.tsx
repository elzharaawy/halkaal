import { stockCategoryChangeText, type StockCategories } from '@tably/domain';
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
  cn,
} from '@tably/ui';
import { Check, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  fail,
  InventoryTabs,
  PageHeader,
  usePermissions,
  useViewer,
  type ActionResult,
} from '../components/bits';
import { useClock } from '../components/location-clock';
import { selectClass } from '../components/po-form';
import { CategoryMenu, NewCategory } from '../components/stock-categories';
import { ValueShare } from '../components/value-share';
import { api, apiOrThrow } from '../lib/api.server';
import { formatMoney } from '../lib/money';
import { loadVenueList } from '../lib/venue.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/inventory-categories';

export const meta: Route.MetaFunction = () => [{ title: 'Categories · Tably HQ' }];
export const handle: PageHandle = { section: 'Inventory', title: 'Categories' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const { venue, venues } = await loadVenueList(request, context);
  // `?location=all` is every venue of the business; without it, the selected one.
  const asked = new URL(request.url).searchParams.get('location');
  const at = asked === 'all' ? null : (venues.find((v) => v.id === asked) ?? venue).id;
  const list = await apiOrThrow<StockCategories>(
    context,
    `/businesses/${venue.businessId}/stock-categories${at ? `?locationId=${at}` : ''}`,
  );
  return { list, venues, businessId: venue.businessId };
}

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const intent = text(form, 'intent');
  const id = text(form, 'id');
  const send = async (path: string, method: 'POST' | 'PATCH', body: object) => {
    const r = await api(context, path, { method, body });
    return r.ok ? ({ ok: true } as const) : fail(r.error?.message ?? 'Something went wrong');
  };
  switch (intent) {
    case 'add':
      return send(`/businesses/${text(form, 'businessId')}/stock-categories`, 'POST', {
        name: text(form, 'name'),
      });
    case 'rename':
      return send(`/stock-categories/${id}`, 'PATCH', { name: text(form, 'name') });
    case 'restore':
      return send(`/stock-categories/${id}`, 'PATCH', { isActive: true });
    case 'archive':
    case 'move':
      if (intent === 'archive' && text(form, 'moves') !== 'yes')
        return send(`/stock-categories/${id}`, 'PATCH', { isActive: false });
      return send(`/stock-categories/${id}/move-items`, 'POST', {
        toCategoryId: text(form, 'toCategoryId') || null,
        archive: intent === 'archive',
      });
    default:
      return fail('Unknown action');
  }
}

export default function Categories({ loaderData }: Route.ComponentProps) {
  const { list, venues, businessId } = loaderData;
  const [params, setParams] = useSearchParams();
  const [archivedToo, setArchivedToo] = useState(false);
  const clock = useClock();
  const viewer = useViewer();
  const canEdit = usePermissions().includes('inventory:categories') && viewer.locationId === null;
  const total = list.stockValueMinor;
  const active = list.categories.filter((c) => c.isActive);
  const put = list.categories.filter((c) => !c.isActive);
  // An archived one that still holds value stays in the list, so no value disappears.
  const rows = [
    ...active.toSorted((a, b) => b.valueMinor - a.valueMinor || a.name.localeCompare(b.name)),
    ...put.filter((c) => archivedToo || c.valueMinor !== 0),
  ];
  const added = list.categories.reduce((s, c) => s + c.valueMinor, 0) + list.none.valueMinor;
  const items = list.categories.reduce((s, c) => s + c.items, 0) + list.none.items;
  const hidden = put.filter((c) => c.valueMinor === 0).length;
  const stillThere = (n: number) =>
    `${n} archived ${n === 1 ? 'item still has' : 'items still have'} value`;
  return (
    <div className="grid gap-3">
      <PageHeader
        description="Your own groups of stock items. They change no account and no amount."
        actions={canEdit ? <NewCategory businessId={businessId} /> : null}
      />
      <InventoryTabs />
      <div className="flex flex-wrap items-center justify-end gap-2">
        {hidden > 0 ? (
          <label className="flex items-center gap-1 text-body">
            <input
              type="checkbox"
              className="size-2 accent-primary"
              checked={archivedToo}
              onChange={(e) => setArchivedToo(e.target.checked)}
            />
            Show archived ({hidden})
          </label>
        ) : null}
        <select
          aria-label="Values of"
          className={cn(selectClass, 'w-auto')}
          value={list.locationId ?? 'all'}
          onChange={(e) => {
            const next = new URLSearchParams(params);
            next.set('location', e.target.value);
            setParams(next);
          }}
        >
          {venues.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
            </option>
          ))}
          {viewer.locationId === null && venues.length > 1 ? (
            <option value="all">All locations</option>
          ) : null}
        </select>
      </div>
      <div className="grid items-start gap-2 xl:grid-cols-[1fr_340px]">
        <div className="grid gap-1.5">
          <Card className="overflow-hidden p-0">
            <Table aria-label="Categories">
              <TableHeader>
                <TableRow>
                  <TableHead>Category</TableHead>
                  <TableHead className="text-right">Items</TableHead>
                  <TableHead className="text-right">Value</TableHead>
                  <TableHead className="text-right">Share</TableHead>
                  <TableHead>
                    <span className="sr-only">Change</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell className="font-medium">
                      <span className="flex items-center gap-1">
                        {c.isActive ? (
                          <Link to={`/inventory?category=${c.id}`} className="hover:underline">
                            {c.name}
                          </Link>
                        ) : (
                          <>
                            {c.name} <StatusPill>Archived</StatusPill>
                          </>
                        )}
                      </span>
                      {c.archivedItems > 0 && c.valueMinor !== c.activeValueMinor ? (
                        <span className="block text-body-sm font-normal text-muted-foreground">
                          {stillThere(c.archivedItems)}
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{c.items}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatMoney(c.valueMinor)}
                    </TableCell>
                    <TableCell>
                      <ValueShare part={c.valueMinor} whole={total} />
                    </TableCell>
                    <TableCell className="w-5 text-right">
                      {canEdit ? (
                        <CategoryMenu category={c} others={active.filter((o) => o.id !== c.id)} />
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
                <TableRow>
                  <TableCell className="font-medium">
                    No category
                    {list.none.items > 0 ? (
                      <Link
                        to="/inventory?category=none"
                        className="block text-body-sm font-normal text-primary hover:underline"
                      >
                        Show these items
                      </Link>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{list.none.items}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatMoney(list.none.valueMinor)}
                  </TableCell>
                  <TableCell>
                    <ValueShare part={list.none.valueMinor} whole={total} />
                  </TableCell>
                  <TableCell />
                </TableRow>
                <TableRow className="font-semibold">
                  <TableCell>Total</TableCell>
                  <TableCell className="text-right tabular-nums">{items}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(added)}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {total > 0 ? '100%' : '–'}
                  </TableCell>
                  <TableCell />
                </TableRow>
              </TableBody>
            </Table>
          </Card>
          {added === total ? (
            <p className="flex items-center gap-1 text-body text-success">
              <Check className="size-2" aria-hidden /> The categories add up to the stock value,{' '}
              {formatMoney(total)}.
            </p>
          ) : (
            <p role="alert" className="flex items-center gap-1 text-body text-danger">
              <TriangleAlert className="size-2" aria-hidden /> The categories add up to{' '}
              {formatMoney(added)}, the stock value is {formatMoney(total)}. Reload the page.
            </p>
          )}
        </div>
        <Card>
          <CardHeader>
            <CardTitle>History</CardTitle>
          </CardHeader>
          <CardContent>
            {list.changes.length === 0 ? (
              <p className="text-body text-muted-foreground">Nothing has been changed yet.</p>
            ) : null}
            <ul className="divide-y">
              {list.changes.map((c) => (
                <li key={c.id} className="py-1.5 first:pt-0">
                  <span className="block text-body">{stockCategoryChangeText(c)}</span>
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
  );
}
