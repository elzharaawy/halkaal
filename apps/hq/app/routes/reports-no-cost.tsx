import { formatQuantity, NO_COST_REASON_LABEL } from '@tably/domain';
import {
  Card,
  cn,
  StatTile,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TabNav,
  tabNavItemActiveClass,
  tabNavItemClass,
} from '@tably/ui';
import { Link, useSearchParams } from 'react-router';
import { PageHeader } from '../components/bits';
import { ExportMenu } from '../components/export-menu';
import { BUYING_TABS, QuerySelect } from '../components/sales-report-bar';
import { formatMoney } from '../lib/money';
import { CATEGORY_LABEL } from '../lib/quantity';
import { recipePath } from '../lib/recipes';
import { loadItemsWithoutCost } from '../lib/sales-report.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/reports-no-cost';

export const meta: Route.MetaFunction = () => [{ title: 'Items without a cost · Tably HQ' }];
export const handle: PageHandle = { section: 'Reports · Inventory', title: 'Items without a cost' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadItemsWithoutCost(request, context);
}

const linkClass = 'font-medium text-primary hover:underline';

export default function ItemsWithoutCostPage({ loaderData }: Route.ComponentProps) {
  const { report: r, locationId, choices } = loaderData;
  const [params] = useSearchParams();
  const dishes = r.menu.filter((m) => m.kind === 'menu_item').length;
  return (
    <div className="grid gap-3">
      <PageHeader
        description="As things stand now. Until these have a cost, food cost and margins leave them out."
        actions={
          <>
            {choices.length > 1 ? (
              <QuerySelect
                key={locationId}
                id="no-cost-location"
                name="location"
                label="Location"
                value={locationId}
                options={choices.map((l) => ({ value: l.id, label: l.name }))}
              />
            ) : null}
            <ExportMenu
              path="/reports/items-without-cost/export"
              query={params.toString()}
              report="items-without-cost"
              locationId={locationId}
            />
          </>
        }
      />
      <TabNav label="Report">
        {BUYING_TABS.map((t) => (
          <Link
            key={t.to}
            to={t.to}
            aria-current={t.label === 'Items without a cost' ? 'page' : undefined}
            className={cn(
              tabNavItemClass,
              t.label === 'Items without a cost' && tabNavItemActiveClass,
            )}
          >
            {t.label}
          </Link>
        ))}
      </TabNav>
      <div className="grid gap-2 md:grid-cols-2">
        <StatTile
          label="Stock items without a cost"
          value={r.stock.length}
          detail={`of ${r.checked.stock}`}
        />
        <StatTile
          label="Menu items without a full cost"
          value={dishes}
          detail={`of ${r.checked.menu}`}
        />
      </div>
      <section aria-labelledby="stock" className="grid gap-1.5">
        <h2 id="stock" className="text-title-sm font-semibold">
          Stock items
        </h2>
        <Card className="overflow-hidden p-0">
          <Table aria-label="Stock items without a cost">
            <TableHeader>
              <TableRow>
                <TableHead>Stock item</TableHead>
                <TableHead>Category</TableHead>
                <TableHead className="text-right">On hand</TableHead>
                <TableHead className="text-right">Used in</TableHead>
                <TableHead>Why</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {r.stock.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-4 text-center text-muted-foreground">
                    Every stock item has a cost.
                  </TableCell>
                </TableRow>
              ) : null}
              {r.stock.map((s) => (
                <TableRow key={s.stockItemId} className="[&>td]:py-1">
                  <TableCell>
                    <Link
                      to={
                        s.reason === 'incomplete' || s.reason === 'no_recipe'
                          ? recipePath('stock_item', s.stockItemId)
                          : `/inventory/${s.stockItemId}`
                      }
                      className={linkClass}
                    >
                      {s.name}
                    </Link>
                    {s.isPrepared ? (
                      <span className="block text-body-sm text-muted-foreground">
                        Prepared item
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell>{CATEGORY_LABEL[s.category]}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatQuantity(s.onHandMilli, s.baseUnit)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {s.usedIn ? `${s.usedIn} ${s.usedIn === 1 ? 'recipe' : 'recipes'}` : '–'}
                  </TableCell>
                  <TableCell>
                    {NO_COST_REASON_LABEL[s.reason]}
                    {s.missing.length ? (
                      <span className="block text-body-sm text-muted-foreground">
                        {s.missing.join(', ')}
                      </span>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      </section>
      <section aria-labelledby="menu" className="grid gap-1.5">
        <h2 id="menu" className="text-title-sm font-semibold">
          Menu items and options
        </h2>
        <Card className="overflow-hidden p-0">
          <Table aria-label="Menu items without a full cost">
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Category or group</TableHead>
                <TableHead className="text-right">Price</TableHead>
                <TableHead>Why</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {r.menu.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4} className="py-4 text-center text-muted-foreground">
                    Every menu item has a full cost.
                  </TableCell>
                </TableRow>
              ) : null}
              {r.menu.map((m) => (
                <TableRow key={m.id}>
                  <TableCell>
                    <Link to={recipePath(m.kind, m.id)} className={linkClass}>
                      {m.name}
                    </Link>
                    {m.kind === 'modifier_option' ? (
                      <span className="block text-body-sm text-muted-foreground">Option</span>
                    ) : null}
                  </TableCell>
                  <TableCell>{m.context}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatMoney(m.priceMinor)}
                  </TableCell>
                  <TableCell>
                    {m.reason === 'no_recipe' ? (
                      <StatusPill tone="warning">No recipe</StatusPill>
                    ) : (
                      <>
                        {NO_COST_REASON_LABEL[m.reason]}
                        {m.missing.length ? (
                          <span className="block text-body-sm text-muted-foreground">
                            {m.missing.join(', ')}
                          </span>
                        ) : null}
                      </>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      </section>
    </div>
  );
}
