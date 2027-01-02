import {
  QUOTATION_FILTER_LABEL,
  QUOTATION_FILTERS,
  QUOTATION_STATE_LABEL,
  type QuotationList,
} from '@tably/domain';
import {
  Button,
  Card,
  CardHeader,
  CardTitle,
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
import { PageHeader, usePermissions } from '../components/bits';
import { CustomerTabs, FilterChips } from '../components/customers';
import { useClockOf } from '../components/location-clock';
import { apiOrThrow } from '../lib/api.server';
import { businessOf } from '../lib/customers.server';
import { countOf } from '../lib/invoices';
import { formatMoney } from '../lib/money';
import { QUOTATION_TONE } from '../lib/quotations';
import { day } from '../lib/reports';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/quotations';

export const meta: Route.MetaFunction = () => [{ title: 'Quotations · Tably HQ' }];
export const handle: PageHandle = { section: 'Customers', title: 'Quotations' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const { businessId } = await businessOf(request, context);
  const query = new URL(request.url).searchParams;
  const filter = QUOTATION_FILTERS.find((f) => f === query.get('filter')) ?? 'all';
  const ask = new URLSearchParams({ filter });
  const customerId = query.get('customer') ?? '';
  if (/^[0-9a-f-]{36}$/.test(customerId)) ask.set('customerId', customerId);
  return {
    filter,
    ofOne: ask.has('customerId'),
    list: await apiOrThrow<QuotationList>(context, `/businesses/${businessId}/quotations?${ask}`),
  };
}

const dash = <span className="text-muted-foreground">–</span>;

/** Design `quotations`. */
export default function QuotationsPage({ loaderData }: Route.ComponentProps) {
  const { list, filter, ofOne } = loaderData;
  const { tiles: t } = list;
  const clockOf = useClockOf();
  const customers = usePermissions().includes('customers:manage');
  return (
    <div className="grid gap-3">
      <PageHeader
        actions={
          <Button asChild>
            <Link to="/quotations/new">New quotation</Link>
          </Button>
        }
      />
      <CustomerTabs />
      <FilterChips
        label="Show"
        value={filter}
        first="all"
        options={QUOTATION_FILTERS.map((f) => ({
          value: f,
          label:
            f === 'draft' && t.drafts
              ? `${QUOTATION_FILTER_LABEL[f]} (${t.drafts})`
              : QUOTATION_FILTER_LABEL[f],
        }))}
      />
      <div className="grid gap-2 md:grid-cols-3">
        <StatTile
          label="Waiting"
          value={formatMoney(t.waitingMinor)}
          detail={countOf(t.waiting, 'quotation')}
        />
        <StatTile
          label="Accepted, not invoiced"
          value={formatMoney(t.toInvoiceMinor)}
          detail={`${countOf(t.toInvoice, 'draft')} to look at`}
        />
        <StatTile
          label="Ending this week"
          value={String(t.ending)}
          detail={t.endingFirst ?? 'None'}
        />
      </div>
      <Card className="overflow-hidden">
        <CardHeader className="border-b">
          <CardTitle>{ofOne ? 'Quotations for one customer' : 'Quotations'}</CardTitle>
          <p className="text-body-sm text-muted-foreground">Nothing here is in the books.</p>
        </CardHeader>
        <Table aria-label="Quotations">
          <TableHeader>
            <TableRow>
              <TableHead>Number</TableHead>
              <TableHead>Customer</TableHead>
              <TableHead>For</TableHead>
              <TableHead>Sent</TableHead>
              <TableHead>Prices until</TableHead>
              <TableHead className="text-right">Total</TableHead>
              <TableHead>
                <span className="sr-only">Status</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="py-4 text-center text-muted-foreground">
                  No quotations here. Choose another filter, or make a new one.
                </TableCell>
              </TableRow>
            ) : null}
            {list.rows.map((r) => {
              const under = [
                r.version > 1 ? `Version ${r.version}` : null,
                r.hasChange ? 'A change is not sent yet' : null,
                r.answerReason ? `“${r.answerReason}”` : null,
              ].filter(Boolean);
              return (
                <TableRow key={r.id} className="tabular-nums">
                  <TableCell className="whitespace-nowrap">
                    <Link to={`/quotations/${r.id}`} className="text-primary hover:underline">
                      {r.number ?? 'Draft'}
                    </Link>
                  </TableCell>
                  <TableCell>
                    {r.customerId && customers ? (
                      <Link
                        to={`/customers/${r.customerId}`}
                        className="text-primary hover:underline"
                      >
                        {r.customerName}
                      </Link>
                    ) : (
                      r.customerName
                    )}
                  </TableCell>
                  <TableCell>
                    {r.title}
                    {under.length ? (
                      <span className="block text-body-sm text-muted-foreground">
                        {under.join(' · ')}
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {r.sentAt ? clockOf(r.locationId).day(r.sentAt) : dash}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {r.lastDay ? day(r.lastDay) : dash}
                  </TableCell>
                  <TableCell className="text-right">{formatMoney(r.totalMinor)}</TableCell>
                  <TableCell>
                    <StatusPill tone={QUOTATION_TONE[r.state]}>
                      {QUOTATION_STATE_LABEL[r.state]}
                    </StatusPill>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </Card>
    </div>
  );
}
