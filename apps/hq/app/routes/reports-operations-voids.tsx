import { voidApproval, type VoidsRefundsReport } from '@tably/domain';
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
} from '@tably/ui';
import { OrderLink } from '../components/order-panel';
import { Link } from 'react-router';
import { OPS_TABS, SalesReportBar, useQueryLink } from '../components/sales-report-bar';
import { formatMoney } from '../lib/money';
import { timeIn } from '../lib/operations-report';
import { loadOperations } from '../lib/sales-report.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/reports-operations-voids';

export const meta: Route.MetaFunction = () => [{ title: 'Voids & refunds · Tably HQ' }];
export const handle: PageHandle = { section: 'Reports · Operations', title: 'Voids & refunds' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadOperations<VoidsRefundsReport>(request, context, 'voids-refunds');
}

const KINDS = [
  { key: null, label: 'All' },
  { key: 'void', label: 'Voids' },
  { key: 'refund', label: 'Refunds' },
] as const;

export default function VoidsRefundsPage({ loaderData }: Route.ComponentProps) {
  const { report: r, range, locationId, choices, kind } = loaderData;
  const link = useQueryLink();
  const asked = r.rows.filter((x) => x.askedByName).length;
  const shown =
    kind === 'void' || kind === 'refund' ? r.rows.filter((x) => x.kind === kind) : r.rows;
  const chip = (active: boolean) =>
    cn(
      'flex h-4.5 items-center rounded-full border px-2 text-body transition-colors',
      active ? 'border-primary bg-primary-soft text-primary' : 'bg-surface hover:bg-muted',
    );
  return (
    <div className="grid gap-3">
      <SalesReportBar
        tabs={OPS_TABS}
        tab="Voids & refunds"
        range={range}
        from={r.from}
        to={r.to}
        locationId={locationId}
        choices={choices}
        shown={r.locations}
        exportPath="/reports/operations/export/voids-refunds"
        report="voids-refunds"
        aside={
          <div className="flex gap-1" role="group" aria-label="Show">
            {KINDS.map((k) => (
              <Link
                key={k.label}
                to={link({ kind: k.key })}
                aria-current={(kind ?? null) === k.key ? 'true' : undefined}
                className={chip((kind ?? null) === k.key)}
              >
                {k.label}
              </Link>
            ))}
          </div>
        }
      />
      <div className="grid gap-2 md:grid-cols-3">
        <StatTile
          label="Voids"
          value={`${r.voids.count} · ${formatMoney(r.voids.amountMinor)}`}
          detail="Sent items taken off open bills"
        />
        <StatTile
          label="Refunds"
          value={`${r.refunds.count} · ${formatMoney(r.refunds.amountMinor)}`}
          detail="Given back after payment, tax and tips included"
        />
        <StatTile
          label="Approved by a manager"
          value={`${r.approved} of ${r.rows.length}`}
          detail={
            asked > 0
              ? `${asked} asked by the kitchen, the rest by staff allowed to do it`
              : 'The rest by staff allowed to do it'
          }
        />
      </div>
      <Card className="overflow-hidden p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>When</TableHead>
              <TableHead>Order</TableHead>
              <TableHead>What</TableHead>
              <TableHead className="text-right">Amount</TableHead>
              <TableHead>Reason</TableHead>
              <TableHead>By</TableHead>
              <TableHead>Approved by</TableHead>
              <TableHead>
                <span className="sr-only">Kind</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="py-4 text-center text-muted-foreground">
                  No voids or refunds on these days.
                </TableCell>
              </TableRow>
            ) : null}
            {shown.map((x, i) => (
              <TableRow key={`${x.kind}-${x.orderId}-${x.at}-${i}`}>
                <TableCell className="whitespace-nowrap">{timeIn(x.at, x.timezone)}</TableCell>
                <TableCell className="tabular-nums">
                  <OrderLink id={x.orderId}>#{x.orderNumber}</OrderLink>
                </TableCell>
                <TableCell>{x.what}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatMoney(x.amountMinor)}
                </TableCell>
                <TableCell>{x.reason ?? '–'}</TableCell>
                <TableCell>{x.byName}</TableCell>
                <TableCell>{voidApproval(x) ?? '–'}</TableCell>
                <TableCell>
                  <StatusPill tone={x.kind === 'void' ? 'warning' : 'danger'}>
                    {x.kind === 'void' ? 'Void' : 'Refund'}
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
