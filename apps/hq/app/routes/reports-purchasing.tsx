import { formatQuantity, unitCostLabel, type SupplierSpend } from '@tably/domain';
import {
  Card,
  StatTile,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { Link } from 'react-router';
import { BUYING_TABS, QuerySelect, SalesReportBar } from '../components/sales-report-bar';
import { formatMoney } from '../lib/money';
import { money } from '../lib/reports';
import { loadPurchasingSpend } from '../lib/sales-report.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/reports-purchasing';

export const meta: Route.MetaFunction = () => [{ title: 'Purchasing spend · Tably HQ' }];
export const handle: PageHandle = { section: 'Reports · Inventory', title: 'Purchasing spend' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadPurchasingSpend(request, context);
}

const some = (minor: number) => (minor ? money(minor) : '–');

export default function PurchasingSpendPage({ loaderData }: Route.ComponentProps) {
  const { report: r, supplier, range, locationId, choices } = loaderData;
  const sum = (f: (s: SupplierSpend) => number) => r.suppliers.reduce((n, s) => n + f(s), 0);
  const deliveries = sum((s) => s.deliveries);
  return (
    <div className="grid gap-3">
      <SalesReportBar
        tabs={BUYING_TABS}
        tab="Purchasing spend"
        range={range}
        from={r.from}
        to={r.to}
        locationId={locationId}
        choices={choices}
        shown={r.locations}
        exportPath="/reports/purchasing/export"
        report="purchasing-spend"
        note="by the day of the delivery, bill or credit note"
        actions={
          <QuerySelect
            key={`supplier-${supplier}`}
            id="spend-supplier"
            name="supplier"
            label="Supplier"
            value={supplier ?? ''}
            options={[
              { value: '', label: 'All suppliers' },
              ...r.choices.map((s) => ({ value: s.id, label: s.name })),
              ...(supplier && !r.choices.some((s) => s.id === supplier)
                ? [{ value: supplier, label: 'Nothing on these days' }]
                : []),
            ]}
          />
        }
      />
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Spend"
          value={money(sum((s) => s.totalMinor))}
          detail="Billed, less credits"
        />
        <StatTile
          label="Goods"
          value={formatMoney(sum((s) => s.goodsMinor))}
          detail={`${deliveries} ${deliveries === 1 ? 'delivery' : 'deliveries'}`}
        />
        <StatTile label="Tax & delivery" value={formatMoney(sum((s) => s.extraMinor))} />
        <StatTile
          label="Credits"
          value={formatMoney(sum((s) => s.creditsMinor))}
          detail="Taken off the spend"
        />
      </div>
      <section aria-labelledby="by-supplier" className="grid gap-1.5">
        <h2 id="by-supplier" className="text-title-sm font-semibold">
          By supplier
        </h2>
        <Card className="overflow-hidden p-0">
          <Table aria-label="Spend by supplier">
            <TableHeader>
              <TableRow>
                <TableHead>Supplier</TableHead>
                <TableHead className="text-right">Deliveries</TableHead>
                <TableHead className="text-right">Goods</TableHead>
                <TableHead className="text-right">Tax & delivery</TableHead>
                <TableHead className="text-right">Other bills</TableHead>
                <TableHead className="text-right">Credits</TableHead>
                <TableHead className="text-right">Total</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {r.suppliers.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="py-4 text-center text-muted-foreground">
                    Nothing was bought on these days.
                  </TableCell>
                </TableRow>
              ) : null}
              {r.suppliers.map((s) => (
                <TableRow key={s.supplierId}>
                  <TableCell className="font-medium">{s.name}</TableCell>
                  <TableCell className="text-right tabular-nums">{s.deliveries || '–'}</TableCell>
                  <TableCell className="text-right tabular-nums">{some(s.goodsMinor)}</TableCell>
                  <TableCell className="text-right tabular-nums">{some(s.extraMinor)}</TableCell>
                  <TableCell className="text-right tabular-nums">{some(s.expensesMinor)}</TableCell>
                  <TableCell className="text-right tabular-nums">{some(-s.creditsMinor)}</TableCell>
                  <TableCell className="text-right font-medium tabular-nums">
                    {money(s.totalMinor)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      </section>
      <section aria-labelledby="by-item" className="grid gap-1.5">
        <h2 id="by-item" className="text-title-sm font-semibold">
          By item
        </h2>
        <Card className="overflow-hidden p-0">
          <Table aria-label="Spend by item">
            <TableHeader>
              <TableRow>
                <TableHead>Stock item</TableHead>
                <TableHead className="text-right">Deliveries</TableHead>
                <TableHead className="text-right">Quantity</TableHead>
                <TableHead className="text-right">Average unit cost</TableHead>
                <TableHead className="text-right">Credits</TableHead>
                <TableHead className="text-right">Spend</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {r.items.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="py-4 text-center text-muted-foreground">
                    No stock was delivered on these days.
                  </TableCell>
                </TableRow>
              ) : null}
              {r.items.map((i) => (
                <TableRow key={i.stockItemId}>
                  <TableCell>
                    <Link
                      to={`/inventory/${i.stockItemId}`}
                      className="font-medium text-primary hover:underline"
                    >
                      {i.name}
                    </Link>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{i.deliveries || '–'}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {i.qtyMilli ? formatQuantity(i.qtyMilli, i.baseUnit) : '–'}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{unitCostLabel(i)}</TableCell>
                  <TableCell className="text-right tabular-nums">{some(-i.creditsMinor)}</TableCell>
                  <TableCell className="text-right font-medium tabular-nums">
                    {money(i.valueMinor)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
        <p className="text-body-sm text-muted-foreground">
          An item’s spend and unit cost hold its share of the sales tax and delivery on the note.
        </p>
      </section>
    </div>
  );
}
