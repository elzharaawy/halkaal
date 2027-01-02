import {
  INVOICE_FILTER_LABEL,
  INVOICE_FILTERS,
  INVOICE_STATE_LABEL,
  type InvoiceRow,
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
import { Link, useSearchParams } from 'react-router';
import { PageHeader, usePermissions } from '../components/bits';
import { CustomerTabs, FilterChips } from '../components/customers';
import { ExportMenu } from '../components/export-menu';
import { RangeRow } from '../components/sales-report-bar';
import { FINANCE_RANGES } from '../lib/finance';
import { countOf, INVOICE_TONE, stateText } from '../lib/invoices';
import { loadInvoiceList } from '../lib/invoices.server';
import { formatMoney } from '../lib/money';
import { day } from '../lib/reports';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/invoices';

export const meta: Route.MetaFunction = () => [{ title: 'Invoices · Tably HQ' }];
export const handle: PageHandle = { section: 'Customers', title: 'Invoices' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadInvoiceList(request, context);
}

const dash = <span className="text-muted-foreground">–</span>;

function StillOwed({ row: r }: { row: InvoiceRow }) {
  if (r.status !== 'issued') return dash;
  if (r.kind === 'bills') return <span className="text-muted-foreground">On the bills</span>;
  return formatMoney(r.leftMinor ?? 0);
}

export default function InvoicesPage({ loaderData }: Route.ComponentProps) {
  const { list, filter, range, ofOne } = loaderData;
  const [params] = useSearchParams();
  const permissions = usePermissions();
  const { tiles: t } = list;
  return (
    <div className="grid gap-3">
      <PageHeader
        actions={
          <>
            <ExportMenu path="/invoices/export" query={params.toString()} report={null} />
            {permissions.includes('invoices:manage') ? (
              <Button asChild>
                <Link to="/invoices/new">New invoice</Link>
              </Button>
            ) : null}
          </>
        }
      />
      <CustomerTabs />
      <FilterChips
        label="Show"
        value={filter}
        first="all"
        options={INVOICE_FILTERS.map((f) => ({
          value: f,
          label:
            f === 'draft' && t.drafts
              ? `${INVOICE_FILTER_LABEL[f]} (${t.drafts})`
              : INVOICE_FILTER_LABEL[f],
        }))}
      />
      <RangeRow ranges={FINANCE_RANGES} range={range} from={list.from} to={list.to} />
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="To be paid"
          value={formatMoney(t.toPayMinor)}
          detail={countOf(t.toPay, 'invoice')}
        />
        <StatTile
          label="Late"
          value={formatMoney(t.lateMinor)}
          detail={
            t.late
              ? `${countOf(t.late, 'invoice')}, ${countOf(t.mostDaysLate, 'day')}`
              : 'No invoice'
          }
        />
        <StatTile
          label="Invoiced this month"
          value={formatMoney(t.invoicedMinor)}
          detail={`After credit notes ${formatMoney(t.afterCreditNotesMinor)}`}
        />
        <StatTile label="Drafts" value={String(t.drafts)} detail="Not in the books" />
      </div>
      <Card className="overflow-hidden">
        <CardHeader className="border-b">
          <CardTitle>{ofOne ? 'Invoices of one customer' : 'Invoices'}</CardTitle>
          <p className="text-body-sm text-muted-foreground">
            Payments go to the oldest due first, over bills and invoices together.
          </p>
        </CardHeader>
        <Table aria-label="Invoices">
          <TableHeader>
            <TableRow>
              <TableHead>Number</TableHead>
              <TableHead>Customer</TableHead>
              <TableHead>Day</TableHead>
              <TableHead>Due</TableHead>
              <TableHead>For</TableHead>
              <TableHead className="text-right">Total</TableHead>
              <TableHead className="text-right">Still owed</TableHead>
              <TableHead>
                <span className="sr-only">Status</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="py-4 text-center text-muted-foreground">
                  No invoices here. Choose other days or another filter, or make a new one.
                </TableCell>
              </TableRow>
            ) : null}
            {list.rows.map((r) => (
              <TableRow key={r.id} className="tabular-nums">
                <TableCell className="whitespace-nowrap">
                  <Link to={`/invoices/${r.id}`} className="text-primary hover:underline">
                    {r.number ?? 'Draft'}
                  </Link>
                </TableCell>
                <TableCell>
                  {r.customerId && permissions.includes('customers:manage') ? (
                    <Link
                      to={`/customers/${r.customerId}?tab=credit`}
                      className="text-primary hover:underline"
                    >
                      {r.customerName}
                    </Link>
                  ) : (
                    r.customerName
                  )}
                </TableCell>
                <TableCell className="whitespace-nowrap">{r.day ? day(r.day) : dash}</TableCell>
                <TableCell className="whitespace-nowrap">{r.dueOn ? day(r.dueOn) : dash}</TableCell>
                <TableCell>
                  {r.about}
                  {r.creditedMinor ? (
                    <span className="block text-body-sm text-muted-foreground">
                      Credit note {formatMoney(r.creditedMinor)}
                    </span>
                  ) : null}
                </TableCell>
                <TableCell className="text-right">{formatMoney(r.totalMinor)}</TableCell>
                <TableCell className="text-right">
                  <StillOwed row={r} />
                </TableCell>
                <TableCell>
                  <StatusPill tone={INVOICE_TONE[r.state]}>
                    {stateText(r, INVOICE_STATE_LABEL[r.state])}
                  </StatusPill>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    </div>
  );
}
