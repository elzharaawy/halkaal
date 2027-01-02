import { formatQuantity } from '@tably/domain';
import { Card, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@tably/ui';
import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router';
import { InventoryTabs, PageHeader } from '../components/bits';
import { ListSearch } from '../components/list-search';
import { Pager } from '../components/pager';
import { QuerySelect, RangeRow } from '../components/sales-report-bar';
import { formatMoney } from '../lib/money';
import { timeIn } from '../lib/operations-report';
import { loadTransfers } from '../lib/sales-report.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/inventory-transfers';

export const meta: Route.MetaFunction = () => [{ title: 'Transfers · Tably HQ' }];
export const handle: PageHandle = { section: 'Inventory', title: 'Transfers' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadTransfers(request, context);
}

export default function TransfersPage({ loaderData }: Route.ComponentProps) {
  const { list, direction, q, range, locationId, choices } = loaderData;
  return (
    <div className="grid gap-3">
      <PageHeader
        description="Stock sent between locations, at what it cost. Send some from a stock item's page."
        actions={
          choices.length > 1 ? (
            <>
              {locationId !== 'all' ? (
                <QuerySelect
                  key={`direction-${direction}`}
                  id="transfers-direction"
                  name="direction"
                  label="Direction"
                  value={direction ?? ''}
                  options={[
                    { value: '', label: 'Sent and received' },
                    { value: 'out', label: 'Sent' },
                    { value: 'in', label: 'Received' },
                  ]}
                />
              ) : null}
              <QuerySelect
                id="transfers-location"
                name="location"
                label="Location"
                value={locationId}
                options={[
                  { value: 'all', label: 'All locations' },
                  ...choices.map((l) => ({ value: l.id, label: l.name })),
                ]}
              />
            </>
          ) : null
        }
      />
      <InventoryTabs />
      <RangeRow range={range} from={list.from} to={list.to}>
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-body text-muted-foreground">
            {list.total} {list.total === 1 ? 'transfer' : 'transfers'} ·{' '}
            {formatMoney(list.valueMinor)}
          </p>
          <ListSearch id="transfers-search" label="Search transfers" placeholder="Stock item" />
        </div>
      </RangeRow>
      <Card className="overflow-hidden p-0">
        <Table aria-label="Transfers">
          <TableHeader>
            <TableRow>
              <TableHead>Sent</TableHead>
              <TableHead>Route</TableHead>
              <TableHead>Stock item</TableHead>
              <TableHead className="text-right">Quantity</TableHead>
              <TableHead className="text-right">Value</TableHead>
              <TableHead>By</TableHead>
              <TableHead>Note</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="py-4 text-center text-muted-foreground">
                  {q || direction
                    ? 'No transfers match these filters.'
                    : 'Nothing was sent on these days.'}
                </TableCell>
              </TableRow>
            ) : null}
            {list.rows.map((t) => (
              <TableRow key={t.id}>
                <TableCell className="whitespace-nowrap">
                  {timeIn(t.occurredAt, t.timezone)}
                </TableCell>
                <TableCell>
                  <span className="flex items-center gap-0.5">
                    {t.fromLocationName}
                    <ArrowRight className="size-2 shrink-0 text-muted-foreground" aria-label="to" />
                    {t.toLocationName}
                  </span>
                </TableCell>
                <TableCell>
                  <Link
                    to={`/inventory/${t.stockItemId}`}
                    className="font-medium text-primary hover:underline"
                  >
                    {t.stockItemName}
                  </Link>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatQuantity(t.qtyMilli, t.baseUnit)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatMoney(t.valueMinor)}
                </TableCell>
                <TableCell>{t.byName}</TableCell>
                <TableCell className="text-muted-foreground">{t.note ?? '–'}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
      <Pager list={list} shown={list.rows.length} />
    </div>
  );
}
