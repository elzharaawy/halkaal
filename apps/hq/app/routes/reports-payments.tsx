import { METHOD_LABEL, netTaken, PAYMENT_CHECK_LABEL, PAYMENT_METHODS } from '@tably/domain';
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
import { AlertTriangle, Check } from 'lucide-react';
import { checkNotes, CheckPill } from '../components/check-pill';
import { OrderLink } from '../components/order-panel';
import { Pager } from '../components/pager';
import { QuerySelect, SalesReportBar } from '../components/sales-report-bar';
import { formatMoney } from '../lib/money';
import { timeIn } from '../lib/operations-report';
import { day, money } from '../lib/reports';
import { loadPayments } from '../lib/sales-report.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/reports-payments';

export const meta: Route.MetaFunction = () => [{ title: 'Payments · Tably HQ' }];
export const handle: PageHandle = { section: 'Reports', title: 'Payments' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadPayments(request, context);
}

const count = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export default function PaymentsPage({ loaderData }: Route.ComponentProps) {
  const { report: r, range, locationId, choices, kind, method, staff, check } = loaderData;
  const all = r.totals.reduce((n, t) => n + netTaken(t), 0);
  const tips = r.totals.reduce((n, t) => n + t.tipMinor, 0);
  const refunds = r.totals.reduce((n, t) => n + t.refunds, 0);
  const refunded = r.totals.reduce((n, t) => n + t.refundedMinor, 0);
  return (
    <div className="grid gap-3">
      <SalesReportBar
        tab="Payments"
        range={range}
        from={r.from}
        to={r.to}
        locationId={locationId}
        choices={choices}
        shown={r.locations}
        exportPath="/reports/payments/export"
        report="payments"
      />
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile label="Taken after refunds" value={money(all)} detail="Tax and tips included" />
        {r.totals.map((t) => (
          <StatTile
            key={t.method}
            label={METHOD_LABEL[t.method]}
            value={money(netTaken(t))}
            detail={count(t.payments, 'payment')}
          />
        ))}
        <StatTile
          label="Refunds"
          value={formatMoney(refunded)}
          detail={`${count(refunds, 'refund')} · tips taken ${formatMoney(tips)}`}
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          <QuerySelect
            key={`method-${method}`}
            id="payments-method"
            name="method"
            label="Method"
            value={method ?? ''}
            options={[
              { value: '', label: 'All methods' },
              ...PAYMENT_METHODS.map((m) => ({ value: m, label: METHOD_LABEL[m] })),
            ]}
          />
          <QuerySelect
            key={`kind-${kind}`}
            id="payments-kind"
            name="kind"
            label="Kind"
            value={kind ?? ''}
            options={[
              { value: '', label: 'Payments and refunds' },
              { value: 'payment', label: 'Payments' },
              { value: 'refund', label: 'Refunds' },
            ]}
          />
          <QuerySelect
            key={`staff-${staff}`}
            id="payments-staff"
            name="staff"
            label="Staff member"
            value={staff ?? ''}
            options={[
              { value: '', label: 'All staff' },
              ...r.staff.map((p) => ({ value: p.id, label: p.name })),
              // Chosen, and nothing of theirs on these days: say so rather than jump back to all.
              ...(staff && !r.staff.some((p) => p.id === staff)
                ? [{ value: staff, label: 'Nothing on these days' }]
                : []),
            ]}
          />
          <QuerySelect
            key={`check-${check}`}
            id="payments-check"
            name="check"
            label="Check"
            value={check ?? ''}
            options={[
              { value: '', label: 'Checked or not' },
              ...(['to_check', 'problem', 'confirmed'] as const).map((c) => ({
                value: c,
                label: PAYMENT_CHECK_LABEL[c],
              })),
            ]}
          />
        </div>
        {r.matchesSales === null ? null : r.matchesSales ? (
          <p className="flex items-center gap-0.5 text-body-sm text-success">
            <Check className="size-2" aria-hidden /> Matches the sales report for these days
          </p>
        ) : (
          <p role="alert" className="flex items-center gap-0.5 text-body-sm text-danger">
            <AlertTriangle className="size-2 shrink-0" aria-hidden /> Differs from the sales report
            for these days. Tell support.
          </p>
        )}
      </div>
      {r.open.count > 0 ? (
        <p role="status" className="rounded-md bg-info-soft px-1.5 py-1 text-body">
          {count(r.open.count, 'payment')} ({formatMoney(r.open.amountMinor)}) on bills not paid in
          full yet: listed below, counted once the bill is paid.
        </p>
      ) : null}
      <Card className="overflow-hidden p-0">
        <Table aria-label="Payments and refunds">
          <TableHeader>
            <TableRow>
              <TableHead>Day</TableHead>
              <TableHead>Taken</TableHead>
              <TableHead>Order</TableHead>
              <TableHead>Location</TableHead>
              <TableHead>Method</TableHead>
              <TableHead>Staff</TableHead>
              <TableHead>Details</TableHead>
              <TableHead className="text-right">Amount</TableHead>
              <TableHead className="text-right">Tip</TableHead>
              <TableHead className="text-right">Total</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {r.rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={10} className="py-4 text-center text-muted-foreground">
                  No payments{' '}
                  {kind || method || staff || check ? 'match these filters' : 'on these days'}.
                </TableCell>
              </TableRow>
            ) : null}
            {r.rows.map((p) => {
              const sign = p.kind === 'refund' ? -1 : 1;
              return (
                <TableRow key={p.id}>
                  <TableCell className="whitespace-nowrap">{day(p.day)}</TableCell>
                  <TableCell className="whitespace-nowrap">{timeIn(p.at, p.timezone)}</TableCell>
                  <TableCell className="tabular-nums">
                    <OrderLink id={p.orderId}>#{p.orderNumber}</OrderLink>
                  </TableCell>
                  <TableCell>{p.locationName}</TableCell>
                  <TableCell>
                    <span className="flex items-center gap-1">
                      {METHOD_LABEL[p.method]}
                      {p.kind === 'refund' ? <StatusPill tone="danger">Refund</StatusPill> : null}
                      {p.billOpen ? <StatusPill tone="info">Bill open</StatusPill> : null}
                      <CheckPill check={p.check} />
                    </span>
                  </TableCell>
                  <TableCell>{p.staffName}</TableCell>
                  <TableCell className="text-muted-foreground">
                    {[
                      p.detail,
                      p.reference ? `Code ${p.reference}` : null,
                      p.approvedByName ? `Approved by ${p.approvedByName}` : null,
                      p.lateOf ? `Late, for ${day(p.lateOf)}` : null,
                      ...checkNotes(p.check),
                    ]
                      .filter(Boolean)
                      .join(' · ') || '–'}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {money(sign * p.amountMinor)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {p.tipMinor ? money(sign * p.tipMinor) : '–'}
                  </TableCell>
                  <TableCell className="text-right font-medium tabular-nums">
                    {money(sign * (p.amountMinor + p.tipMinor))}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </Card>
      <Pager list={r} shown={r.rows.length} />
    </div>
  );
}
