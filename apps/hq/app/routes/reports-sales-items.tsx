import { type SalesItemsReport } from '@tably/domain';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  cn,
  StatTile,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { Link } from 'react-router';
import { QuerySelect, SalesReportBar } from '../components/sales-report-bar';
import { formatMoney } from '../lib/money';
import { pct } from '../lib/reports';
import {
  CLASS_HINT,
  CLASS_LABEL,
  CLASS_TONE,
  marginPct,
  mixLabel,
  salesMoney,
} from '../lib/sales-report';
import { loadSalesItems } from '../lib/sales-report.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/reports-sales-items';

export const meta: Route.MetaFunction = () => [{ title: 'Sales by item · Tably HQ' }];
export const handle: PageHandle = { section: 'Reports', title: 'Sales by item' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadSalesItems(request, context);
}

export default function SalesByItemPage({ loaderData }: Route.ComponentProps) {
  const { report, range, locationId, choices, category } = loaderData;
  const t = report.totals;
  const menuItems = report.items.length;
  return (
    <div className="grid gap-3">
      <SalesReportBar
        tab="By item"
        range={range}
        from={report.from}
        to={report.to}
        locationId={locationId}
        choices={choices}
        shown={report.locations}
        exportPath="/reports/sales/items/export"
        report="sales-items"
        note="refunds taken off · voids left out"
        actions={
          <QuerySelect
            id="sales-category"
            name="category"
            label="Category"
            value={category}
            options={[
              { value: 'all', label: 'All categories' },
              ...report.categories.map((c) => ({ value: c.id, label: c.name })),
            ]}
          />
        }
      />
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Items sold"
          value={t.units.toLocaleString('en-US')}
          detail={`${menuItems} menu ${menuItems === 1 ? 'item' : 'items'}`}
        />
        <StatTile
          label="Net sales"
          value={salesMoney(t.netMinor)}
          detail="Before tax, after refunds"
        />
        <StatTile
          label="Recipe cost"
          value={formatMoney(t.costMinor)}
          detail={`${pct(t.costMinor, t.netMinor - t.uncostedNetMinor)} of costed net · today’s recipe costs`}
        />
        <StatTile
          label="Without a recipe"
          value={`${t.withoutRecipe} ${t.withoutRecipe === 1 ? 'item' : 'items'}`}
          detail={`${formatMoney(t.uncostedNetMinor)} of sales not costed`}
        />
      </div>
      <div className="grid items-start gap-2 xl:grid-cols-[minmax(0,1fr)_340px]">
        <Card className="overflow-hidden p-0">
          <ItemTable report={report} />
        </Card>
        <Engineering report={report} />
      </div>
    </div>
  );
}

function ItemTable({ report }: { report: SalesItemsReport }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Menu item</TableHead>
          <TableHead className="text-right">Sold</TableHead>
          <TableHead className="text-right">Net</TableHead>
          <TableHead className="text-right">Mix</TableHead>
          <TableHead className="text-right">Cost each</TableHead>
          <TableHead className="text-right">Margin</TableHead>
          <TableHead>Class</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {report.items.length === 0 ? (
          <TableRow>
            <TableCell colSpan={7} className="py-4 text-center text-muted-foreground">
              Nothing sold on these days.
            </TableCell>
          </TableRow>
        ) : null}
        {report.items.map((i) => (
          <TableRow key={i.menuItemId ?? `name:${i.name}`}>
            <TableCell>
              <div className="font-medium">{i.name}</div>
              <div className="text-body-sm text-muted-foreground">{i.categoryName}</div>
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {i.units.toLocaleString('en-US')}
            </TableCell>
            <TableCell className="text-right tabular-nums">{salesMoney(i.netMinor)}</TableCell>
            <TableCell className="text-right tabular-nums">{mixLabel(i.mixPpm)}</TableCell>
            <TableCell className="text-right tabular-nums">
              {i.costEachMinor === null ? '–' : formatMoney(i.costEachMinor)}
            </TableCell>
            <TableCell className="text-right tabular-nums">{marginPct(i) ?? '–'}</TableCell>
            <TableCell>
              {i.class === 'no_recipe' && i.menuItemId ? (
                <Link to={`/recipes/menu_item/${i.menuItemId}`}>
                  <StatusPill tone={CLASS_TONE[i.class]}>{CLASS_LABEL[i.class]}</StatusPill>
                </Link>
              ) : (
                <StatusPill tone={CLASS_TONE[i.class]}>{CLASS_LABEL[i.class]}</StatusPill>
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

const QUADRANTS = [
  ['puzzle', 'bg-warning-soft text-warning'],
  ['star', 'bg-success-soft text-success'],
  ['dog', 'bg-danger-soft text-danger'],
  ['plowhorse', 'bg-info-soft text-info'],
] as const;

function Engineering({ report }: { report: SalesItemsReport }) {
  const count = (c: string) => report.items.filter((i) => i.class === c).length;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Menu engineering</CardTitle>
        <p className="text-body-sm text-muted-foreground">
          Popularity (mix against an even share) and margin (against the average margin)
        </p>
      </CardHeader>
      <CardContent className="grid gap-1.5">
        <div className="grid grid-cols-2 gap-1">
          {QUADRANTS.map(([c, tone]) => (
            <div key={c} className={cn('grid gap-0.5 rounded-lg p-1.5', tone)}>
              <span className="font-semibold">{CLASS_LABEL[c]}</span>
              <span className="text-title-sm font-semibold tabular-nums text-foreground">
                {count(c)}
              </span>
              <span className="text-body-sm text-muted-foreground">{CLASS_HINT[c]}</span>
            </div>
          ))}
        </div>
        <p className="text-body-sm text-muted-foreground">
          Items without a recipe are not classed. Costs come from the recipes in force today, at
          each location’s average cost; modifiers are not costed.
        </p>
      </CardContent>
    </Card>
  );
}
