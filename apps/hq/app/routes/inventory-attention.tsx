import {
  formatQuantity,
  type DeductionRun,
  type RefundedSale,
  type StockAttention,
  type StockBaseUnit,
} from '@tably/domain';
import {
  Button,
  Modal,
  ModalClose,
  ModalContent,
  ModalFooter,
  ModalTrigger,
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
import { OrderLink } from '../components/order-panel';
import { RotateCcw, Undo2 } from 'lucide-react';
import { Link, useFetcher } from 'react-router';
import {
  FormError,
  InventoryTabs,
  PageHeader,
  TextField,
  fail,
  useDialogState,
  usePermissions,
  type ActionResult,
} from '../components/bits';
import { api, apiOrThrow } from '../lib/api.server';
import { COUNT_UNIT, readQuantity } from '../lib/quantity';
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
  const { sales } = await apiOrThrow<{ sales: RefundedSale[] }>(
    context,
    `/locations/${data.locationId}/refunded-sales?days=30`,
  );
  const { runs } = await apiOrThrow<{ runs: DeductionRun[] }>(
    context,
    `/locations/${data.locationId}/deduction-runs`,
  );
  return {
    attention,
    items: data.items,
    locationId: data.locationId,
    locationName: data.locationName,
    sales,
    runs: runs.slice(0, 5),
  };
}

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  if (text(form, 'kind') === 'rerun') {
    const run = await api<DeductionRun>(
      context,
      `/locations/${text(form, 'locationId')}/deduction-runs`,
      {
        method: 'POST',
        body: { from: text(form, 'from'), to: text(form, 'to') },
      },
    );
    if (!run.ok) return fail(run.error?.message ?? 'Could not re-run the deductions');
    return {
      ok: true,
      message: `Re-ran ${run.data.orders} sales: ${run.data.changed} changed`,
    };
  }
  const base = text(form, 'baseUnit') as StockBaseUnit;
  const qty = readQuantity(text(form, 'quantity'), base, COUNT_UNIT[base]);
  if (!qty) return fail(`Say how much goes back, like 0.2 ${COUNT_UNIT[base]}`);
  const done = await api(context, `/orders/${text(form, 'orderId')}/stock-returns`, {
    method: 'POST',
    body: {
      stockItemId: text(form, 'stockItemId'),
      qtyMilli: qty,
      note: text(form, 'note') || null,
    },
  });
  return done.ok ? { ok: true } : fail(done.error?.message ?? 'Could not return the stock');
}

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

function Rerun({ locationId, since }: { locationId: string; since: string }) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline">
          <RotateCcw aria-hidden /> Re-run deductions
        </Button>
      </ModalTrigger>
      <ModalContent
        title="Re-run deductions"
        description="Deduct the paid sales of these trading days again with today's recipes, after a recipe was added or fixed. The difference is booked as corrections to stock and cost of sales; nothing is edited. At most 31 days."
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="kind" value="rerun" />
          <input type="hidden" name="locationId" value={locationId} />
          <div className="grid grid-cols-2 gap-2">
            <TextField
              id="rerun-from"
              name="from"
              type="date"
              label="From"
              defaultValue={since}
              required
            />
            <TextField
              id="rerun-to"
              name="to"
              type="date"
              label="To"
              defaultValue={isoDay(new Date())}
              required
            />
          </div>
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={fetcher.state !== 'idle'}>
              {fetcher.state !== 'idle' ? 'Re-running…' : 'Re-run'}
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

function ReturnStock({ sale, item }: { sale: RefundedSale; item: RefundedSale['items'][number] }) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const left = item.takenMilli - item.returnedMilli;
  const unit = COUNT_UNIT[item.baseUnit] === 'l' ? 'L' : COUNT_UNIT[item.baseUnit];
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          aria-label={`Return ${item.name} of order #${sale.orderNumber}`}
        >
          <Undo2 aria-hidden /> Return
        </Button>
      </ModalTrigger>
      <ModalContent
        title={`Return ${item.name} to stock`}
        description={`Order #${sale.orderNumber} took ${formatQuantity(item.takenMilli, item.baseUnit)}; ${formatQuantity(left, item.baseUnit)} can go back. It comes back at the cost it left with (inventory up, cost of sales down).`}
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="orderId" value={sale.orderId} />
          <input type="hidden" name="stockItemId" value={item.stockItemId} />
          <input type="hidden" name="baseUnit" value={item.baseUnit} />
          <TextField
            id="return-qty"
            name="quantity"
            label="Quantity"
            hint={`A bare number is ${unit}`}
            inputMode="decimal"
            required
          />
          <TextField id="return-note" name="note" label="Note (optional)" maxLength={200} />
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={fetcher.state !== 'idle'}>
              Return to stock
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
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
  const { attention, items, locationId, locationName, sales, runs } = loaderData;
  const perms = usePermissions();
  const itemOf = new Map(items.map((i) => [i.id, i]));
  const soldWithout = attention.noRecipe.reduce((n, r) => n + r.quantity, 0);
  return (
    <>
      <PageHeader
        description={`What stops ${locationName}'s stock from being right: sales that took nothing out, and stock below zero.`}
        actions={
          perms.includes('inventory:manage') ? (
            <Rerun locationId={locationId} since={attention.since} />
          ) : null
        }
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
                        <OrderLink id={f.orderId}>#{f.orderNumber}</OrderLink>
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
                After fixing a recipe, later sales deduct; re-run deductions to correct the days
                before.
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

      <Card>
        <CardHeader className="flex-row items-center justify-between">
          <CardTitle>Refunded sales</CardTitle>
          <span className="text-body text-muted-foreground">
            last 30 days · a refund does not put stock back by itself
          </span>
        </CardHeader>
        <CardContent className="px-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-3">Order</TableHead>
                <TableHead>Stock item</TableHead>
                <TableHead className="text-right">Taken</TableHead>
                <TableHead className="text-right">Returned</TableHead>
                <TableHead>
                  <span className="sr-only">Action</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sales.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="text-center text-muted-foreground">
                    No refunded sales took stock.
                  </TableCell>
                </TableRow>
              ) : null}
              {sales.flatMap((sale) =>
                sale.items.map((item, n) => (
                  <TableRow key={`${sale.orderId}-${item.stockItemId}`}>
                    <TableCell className="pl-3">
                      {n === 0 ? (
                        <>
                          <OrderLink id={sale.orderId}>#{sale.orderNumber}</OrderLink>
                          <div className="text-caption text-muted-foreground">
                            {sale.tradingDay} · refunded {formatMoney(sale.refundedMinor)}
                          </div>
                        </>
                      ) : null}
                    </TableCell>
                    <TableCell>{item.name}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatQuantity(item.takenMilli, item.baseUnit)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {item.returnedMilli ? formatQuantity(item.returnedMilli, item.baseUnit) : '—'}
                    </TableCell>
                    <TableCell className="pr-3 text-right">
                      {perms.includes('inventory:receive') &&
                      item.returnedMilli < item.takenMilli ? (
                        <ReturnStock sale={sale} item={item} />
                      ) : null}
                    </TableCell>
                  </TableRow>
                )),
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {runs.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>Recent re-runs</CardTitle>
          </CardHeader>
          <CardContent className="px-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-3">Days</TableHead>
                  <TableHead className="text-right">Sales</TableHead>
                  <TableHead className="text-right">Changed</TableHead>
                  <TableHead className="text-right">Cost of sales</TableHead>
                  <TableHead className="pr-3">By</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {runs.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="pl-3">
                      {r.fromDay === r.toDay ? r.fromDay : `${r.fromDay} to ${r.toDay}`}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{r.orders}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.changed}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {r.valueMinor > 0 ? '+' : ''}
                      {formatMoney(r.valueMinor)}
                    </TableCell>
                    <TableCell className="pr-3">
                      {r.byName} · {when(r.createdAt)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}
