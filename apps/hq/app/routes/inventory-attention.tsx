import { formatQuantity, type StockAttention } from '@tably/domain';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  StatTile,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { Link } from 'react-router';
import { InventoryTabs, PageHeader } from '../components/bits';
import { apiOrThrow } from '../lib/api.server';
import { loadInventoryContext } from '../lib/inventory.server';
import { formatMoney } from '../lib/money';
import { recipePath } from '../lib/recipes';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/inventory-attention';

export const meta: Route.MetaFunction = () => [{ title: 'Needs attention · Tably HQ' }];

export const handle: PageHandle = { section: 'Inventory', title: 'Needs attention' };

const DAYS = 7;

export async function loader({ request, context }: Route.LoaderArgs) {
  const data = await loadInventoryContext(request, context);
  const attention = await apiOrThrow<StockAttention>(
    context,
    `/locations/${data.locationId}/stock-attention?days=${DAYS}`,
  );
  return { attention, items: data.items, locationName: data.locationName };
}

const when = (iso: string) => {
  const d = new Date(iso);
  const today = new Date();
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === today.toDateString()
    ? `Today ${time}`
    : `${d.toLocaleDateString('en-US', { day: 'numeric', month: 'short' })} ${time}`;
};

export default function InventoryAttention({ loaderData }: Route.ComponentProps) {
  const { attention, items, locationName } = loaderData;
  const itemOf = new Map(items.map((i) => [i.id, i]));
  const soldWithout = attention.noRecipe.reduce((n, r) => n + r.quantity, 0);
  return (
    <>
      <PageHeader
        description={`What stops ${locationName}'s stock from being right: sales that took nothing out, and stock below zero.`}
      />
      <InventoryTabs />
      <div className="grid gap-2 md:grid-cols-3">
        <StatTile
          label="Sold without a recipe"
          value={String(soldWithout)}
          detail="Their ingredients are not taken out of stock"
        />
        <StatTile
          label="Sales that could not deduct"
          value={String(attention.failed.length)}
          detail={`Last ${DAYS} days · the sales were still posted`}
        />
        <StatTile
          label="Negative stock"
          value={String(attention.negative.length)}
          detail="Counts or deliveries are missing"
        />
      </div>
      <div className="grid items-start gap-3 xl:grid-cols-2">
        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>Sold without a recipe</CardTitle>
            <span className="text-body text-muted-foreground">last {DAYS} days</span>
          </CardHeader>
          <CardContent className="px-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-3">Menu item</TableHead>
                  <TableHead className="text-right">Sold</TableHead>
                  <TableHead className="text-right">Sales</TableHead>
                  <TableHead>
                    <span className="sr-only">Action</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {attention.noRecipe.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={4} className="text-center text-muted-foreground">
                      Every item sold has a recipe.
                    </TableCell>
                  </TableRow>
                ) : null}
                {attention.noRecipe.map((r) => (
                  <TableRow key={r.menuItemId}>
                    <TableCell className="pl-3 font-medium">{r.name}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.quantity}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatMoney(r.netMinor)}
                    </TableCell>
                    <TableCell className="pr-3 text-right">
                      <Link
                        to={recipePath('menu_item', r.menuItemId)}
                        className="text-primary hover:underline"
                      >
                        {r.hasRecipeNow ? 'Recipe added' : 'Add recipe'}
                      </Link>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <div className="grid gap-3">
          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle>Sales that could not deduct</CardTitle>
              <span className="text-body text-muted-foreground">the sale itself posted</span>
            </CardHeader>
            <CardContent className="px-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-3">Order</TableHead>
                    <TableHead>Why</TableHead>
                    <TableHead>
                      <span className="sr-only">Action</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {attention.failed.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={3} className="text-center text-muted-foreground">
                        Nothing failed.
                      </TableCell>
                    </TableRow>
                  ) : null}
                  {attention.failed.map((f) => (
                    <TableRow key={f.id}>
                      <TableCell className="pl-3">
                        <div className="font-medium">#{f.orderNumber}</div>
                        <div className="text-caption text-muted-foreground">
                          {when(f.occurredAt)}
                        </div>
                      </TableCell>
                      <TableCell>{f.message ?? f.name}</TableCell>
                      <TableCell className="pr-3 text-right">
                        {f.stockItemId ? (
                          <Link
                            to={`/inventory/${f.stockItemId}`}
                            className="text-primary hover:underline"
                          >
                            Open item
                          </Link>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <p className="px-3 pt-1.5 text-caption text-muted-foreground">
                After fixing a recipe, later sales deduct; re-running past dates comes with stock
                counts.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Negative stock</CardTitle>
            </CardHeader>
            <CardContent className="px-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-3">Stock item</TableHead>
                    <TableHead className="text-right">On hand</TableHead>
                    <TableHead>
                      <span className="sr-only">Action</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {attention.negative.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={3} className="text-center text-muted-foreground">
                        Nothing is below zero.
                      </TableCell>
                    </TableRow>
                  ) : null}
                  {attention.negative.map((n) => {
                    const item = itemOf.get(n.stockItemId);
                    return (
                      <TableRow key={n.stockItemId}>
                        <TableCell className="pl-3">
                          <div className="font-medium">{item?.name ?? 'Unknown item'}</div>
                          {n.supplierName ? (
                            <div className="text-caption text-muted-foreground">
                              {n.supplierName}
                            </div>
                          ) : null}
                        </TableCell>
                        <TableCell className="text-right tabular-nums text-danger">
                          {item ? formatQuantity(n.qtyMilli, item.baseUnit) : n.qtyMilli}
                        </TableCell>
                        <TableCell className="pr-3 text-right">
                          <Link
                            to={`/inventory/${n.stockItemId}`}
                            className="text-primary hover:underline"
                          >
                            Receive or count
                          </Link>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  );
}
