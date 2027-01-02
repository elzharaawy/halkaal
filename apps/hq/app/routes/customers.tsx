import {
  CUSTOMER_FILTER_LABEL,
  CUSTOMER_FILTERS,
  CUSTOMERS_SHOWN,
  type CustomerRow,
} from '@tably/domain';
import {
  Card,
  StatTile,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { ChevronRight } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { PageHeader } from '../components/bits';
import { CustomerForm, CustomerTabs, FilterChips } from '../components/customers';
import { ExportMenu } from '../components/export-menu';
import { ListSearch } from '../components/list-search';
import { customerAction, loadCustomers } from '../lib/customers.server';
import { formatMoney } from '../lib/money';
import { day, pct } from '../lib/reports';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/customers';

export const meta: Route.MetaFunction = () => [{ title: 'Customers · Tably HQ' }];
export const handle: PageHandle = { section: 'Customers', title: 'Customers' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadCustomers(request, context);
}
export async function action({ request, context }: Route.ActionArgs) {
  return customerAction(request, context);
}

const month = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });

function Credit({ credit }: { credit: CustomerRow['credit'] }) {
  if (!credit) return <span className="text-muted-foreground">None</span>;
  return (
    <span className="flex flex-wrap items-center gap-1 tabular-nums">
      <span className="whitespace-nowrap">
        {formatMoney(credit.owedMinor)}{' '}
        <span className="text-muted-foreground">
          of {formatMoney(credit.limitMinor).replace(/\.00$/, '')}
        </span>
      </span>
      {credit.hold ? (
        <StatusPill tone="danger">On hold</StatusPill>
      ) : credit.overLimit ? (
        <StatusPill tone="danger">Over the limit</StatusPill>
      ) : null}
    </span>
  );
}

export default function CustomersPage({ loaderData }: Route.ComponentProps) {
  const { list, filter, q } = loaderData;
  const [params] = useSearchParams();
  const { tiles } = list;
  return (
    <div className="grid gap-3">
      <PageHeader
        actions={
          <>
            <ExportMenu path="/customers/export" query={params.toString()} report={null} />
            <CustomerForm businessId={list.businessId} />
          </>
        }
      />
      <CustomerTabs />
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Customers"
          value={tiles.customers.toLocaleString('en-US')}
          detail={`${tiles.addedThisMonth} added this month`}
        />
        <StatTile
          label="Came in the last 30 days"
          value={tiles.recent.toLocaleString('en-US')}
          detail={tiles.customers ? `${pct(tiles.recent, tiles.customers)} of them` : 'None yet'}
        />
        <StatTile
          label="Owed on guest credit"
          value={formatMoney(tiles.owedMinor)}
          detail={`${tiles.accountsOwing} ${tiles.accountsOwing === 1 ? 'account' : 'accounts'} with a balance`}
        />
        <StatTile
          label="May be e-mailed offers"
          value={tiles.offersOk.toLocaleString('en-US')}
          detail="They said yes, with the date kept"
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <FilterChips
          label="Show"
          value={filter}
          first="all"
          options={CUSTOMER_FILTERS.map((f) => ({ value: f, label: CUSTOMER_FILTER_LABEL[f] }))}
        />
        <ListSearch
          id="customers-search"
          label="Search customers"
          placeholder="Name, phone or e-mail"
        />
      </div>
      <Card className="overflow-hidden p-0">
        <Table aria-label="Customers">
          <TableHeader>
            <TableRow>
              <TableHead>Customer</TableHead>
              <TableHead>Contact</TableHead>
              <TableHead className="text-right">Visits</TableHead>
              <TableHead className="text-right">Spent</TableHead>
              <TableHead>Last visit</TableHead>
              <TableHead>Guest credit</TableHead>
              <TableHead>
                <span className="sr-only">Open</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="py-4 text-center text-muted-foreground">
                  {tiles.customers === 0
                    ? 'No customers yet. Add the first one, if they agree.'
                    : q
                      ? 'Nobody matches this search.'
                      : 'Nobody here.'}
                </TableCell>
              </TableRow>
            ) : null}
            {list.rows.map((c) => (
              <TableRow key={c.id}>
                <TableCell>
                  <Link to={`/customers/${c.id}`} className="font-medium hover:underline">
                    {c.name}
                  </Link>
                  <span className="block text-body-sm text-muted-foreground">
                    {c.isCompany ? 'Company' : `Since ${month(c.since)}`}
                  </span>
                </TableCell>
                <TableCell>
                  {c.phone ?? <span className="text-muted-foreground">No phone</span>}
                  <span className="block text-body-sm text-muted-foreground">
                    {c.email ?? 'No e-mail'}
                  </span>
                </TableCell>
                <TableCell className="text-right tabular-nums">{c.visits}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatMoney(c.spentMinor)}
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {c.lastVisitOn ? (
                    day(c.lastVisitOn)
                  ) : (
                    <span className="text-muted-foreground">Never</span>
                  )}
                </TableCell>
                <TableCell>
                  <Credit credit={c.credit} />
                </TableCell>
                <TableCell className="text-right">
                  <Link to={`/customers/${c.id}`} aria-label={`Open ${c.name}`}>
                    <ChevronRight className="ml-auto size-2" aria-hidden />
                  </Link>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
      <p className="text-body-sm text-muted-foreground">
        {list.found > CUSTOMERS_SHOWN
          ? `The first ${CUSTOMERS_SHOWN} of ${list.found}: search to find the others. `
          : ''}
        Spent is what they paid for, before tax and after refunds. Guests of online orders are not
        added here on their own.
      </p>
    </div>
  );
}
