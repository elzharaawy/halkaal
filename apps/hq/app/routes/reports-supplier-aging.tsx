import {
  AGE_GROUP_LABEL,
  AGE_GROUPS,
  SUPPLIER_PAID_FROM,
  type Aging,
  type SupplierAging,
  type SupplierPaymentsReport,
} from '@tably/domain';
import {
  Button,
  Card,
  CardHeader,
  CardTitle,
  cn,
  StatTile,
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
import { Fragment } from 'react';
import { Form, Link, useSearchParams } from 'react-router';
import { AccountName } from '../components/account-name';
import { PageHeader, usePermissions } from '../components/bits';
import { BooksCheck } from '../components/books-check';
import { ExportMenu } from '../components/export-menu';
import { selectClass } from '../components/po-form';
import { QuerySelect, RangeRow, useQueryLink } from '../components/sales-report-bar';
import { loadSupplierDebts } from '../lib/debts.server';
import { FINANCE_RANGES } from '../lib/finance';
import { day, money } from '../lib/reports';
import { daysLabel } from '../lib/sales-report';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/reports-supplier-aging';

export const meta: Route.MetaFunction = () => [{ title: 'Supplier bills by age · Tably HQ' }];
export const handle: PageHandle = { section: 'Reports · Finance', title: 'Supplier bills by age' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadSupplierDebts(request, context);
}

const some = (minor: number) => (minor ? money(minor) : '–');
const bills = (n: number) => `${n} ${n === 1 ? 'bill' : 'bills'}`;

/** A bill, which opens for people who may see purchasing. */
function BillLink({ id, children }: { id: string; children: string }) {
  return usePermissions().includes('inventory:view') ? (
    <Link to={`/purchasing/bills/${id}`} className="font-medium text-primary hover:underline">
      {children}
    </Link>
  ) : (
    <>{children}</>
  );
}

export default function SupplierAgingPage({ loaderData }: Route.ComponentProps) {
  const { tab, report, range, locationId, choices } = loaderData;
  const [params] = useSearchParams();
  const link = useQueryLink();
  const payments = tab === 'payments';
  return (
    <div className="grid gap-3">
      <PageHeader
        actions={
          <>
            {choices.length > 1 ? (
              <QuerySelect
                id="aging-location"
                name="location"
                label="Location"
                value={locationId}
                options={[
                  { value: 'all', label: 'All locations' },
                  ...choices.map((l) => ({ value: l.id, label: l.name })),
                ]}
              />
            ) : null}
            <ExportMenu
              path="/reports/supplier-aging/export"
              query={params.toString()}
              report={payments ? null : 'supplier-aging'}
              locationId={locationId}
            />
          </>
        }
      />
      <TabNav label="Report">
        {(['By age', 'Payments'] as const).map((label, i) => (
          <Link
            key={label}
            to={link({ tab: i ? 'payments' : null, supplier: null })}
            aria-current={payments === (i === 1) ? 'page' : undefined}
            className={cn(tabNavItemClass, payments === (i === 1) && tabNavItemActiveClass)}
          >
            {label}
          </Link>
        ))}
      </TabNav>
      {loaderData.tab === 'payments' ? (
        <Payments report={loaderData.report} range={range} supplier={loaderData.supplier} />
      ) : (
        <ByAge report={report as SupplierAging} />
      )}
    </div>
  );
}

const Ages = ({ of }: { of: Aging }) => (
  <>
    {AGE_GROUPS.map((g) => (
      <TableCell key={g} className="text-right tabular-nums">
        {some(of[g])}
      </TableCell>
    ))}
    <TableCell className="text-right tabular-nums">{money(of.totalMinor)}</TableCell>
  </>
);

function ByAge({ report: r }: { report: SupplierAging }) {
  const [params] = useSearchParams();
  const all = r.suppliers.flatMap((s) => s.bills);
  const late = all.filter((b) => b.group !== 'notDue');
  const { books } = r;
  const account = r.account ? <AccountName account={r.account} /> : 'account 2300';
  return (
    <>
      <Form method="get" className="flex flex-wrap items-center gap-1">
        {[...params].map(([k, v]) =>
          k === 'asOf' ? null : <input key={k} type="hidden" name={k} value={v} />,
        )}
        <label htmlFor="aging-as-of" className="text-body text-muted-foreground">
          As of
        </label>
        <input
          key={r.asOf}
          id="aging-as-of"
          type="date"
          name="asOf"
          defaultValue={r.asOf}
          className={cn(selectClass, 'w-auto')}
        />
        <Button type="submit" variant="outline">
          Show
        </Button>
      </Form>
      <div className="grid gap-2 md:grid-cols-3">
        <StatTile
          label="Unpaid"
          value={money(r.totals.totalMinor)}
          detail={`${bills(all.length)}, ${r.suppliers.length} ${r.suppliers.length === 1 ? 'supplier' : 'suppliers'}`}
        />
        <StatTile
          label="Late"
          value={money(r.totals.totalMinor - r.totals.notDue)}
          detail={bills(late.length)}
        />
        <StatTile
          label="Over 90 days late"
          value={money(r.totals.over90)}
          detail={bills(all.filter((b) => b.group === 'over90').length)}
        />
      </div>
      {books ? (
        <BooksCheck matches={books.matches}>
          {money(books.billsMinor)} on bills
          {books.typedMinor ? ` and ${money(books.typedMinor)} typed by hand` : ''}{' '}
          {books.matches ? 'equal' : 'do not equal'} the {money(books.balanceMinor)} on {account}.
          {books.matches ? '' : ' Nothing has been changed; tell support.'}
        </BooksCheck>
      ) : null}
      <Card role="region" aria-label="By supplier" className="overflow-hidden">
        <CardHeader className="border-b">
          <CardTitle>By supplier</CardTitle>
          <p className="text-body-sm text-muted-foreground">
            Days late, counted from the day each bill was due.
          </p>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Supplier</TableHead>
              {AGE_GROUPS.map((g) => (
                <TableHead key={g} className="text-right">
                  {AGE_GROUP_LABEL[g]}
                </TableHead>
              ))}
              <TableHead className="text-right">Unpaid</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {r.suppliers.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="py-4 text-center text-muted-foreground">
                  No supplier bill was unpaid on {day(r.asOf)}.
                </TableCell>
              </TableRow>
            ) : null}
            {r.suppliers.map((s) => (
              <Fragment key={s.supplierId}>
                <TableRow className="font-semibold">
                  <TableCell>{s.name}</TableCell>
                  <Ages of={s} />
                </TableRow>
                {s.bills.map((b) => (
                  <TableRow key={b.id}>
                    <TableCell className="pl-4">
                      <BillLink id={b.id}>{b.label}</BillLink>
                      <span className="block text-body-sm text-muted-foreground">
                        {day(b.billDate)} · due {day(b.dueDate)} · {b.locationName}
                      </span>
                    </TableCell>
                    {AGE_GROUPS.map((g) => (
                      <TableCell key={g} className="text-right tabular-nums">
                        {g === b.group ? money(b.unpaidMinor) : ''}
                      </TableCell>
                    ))}
                    <TableCell className="text-right tabular-nums">
                      {money(b.unpaidMinor)}
                    </TableCell>
                  </TableRow>
                ))}
              </Fragment>
            ))}
            {r.suppliers.length > 0 ? (
              <TableRow className="font-semibold">
                <TableCell>Total</TableCell>
                <Ages of={r.totals} />
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </Card>
    </>
  );
}

function Payments({
  report: r,
  range,
  supplier,
}: {
  report: SupplierPaymentsReport;
  range: string;
  supplier: string | null;
}) {
  const { bankMinor, cashMinor, creditsMinor } = r.totals;
  return (
    <>
      <RangeRow ranges={FINANCE_RANGES} range={range} from={r.from} to={r.to}>
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-body text-muted-foreground">{daysLabel(r.from, r.to)}</p>
          <QuerySelect
            key={`supplier-${supplier}`}
            id="paid-supplier"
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
        </div>
      </RangeRow>
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Paid"
          value={money(bankMinor + cashMinor)}
          detail={`${r.payments.length} ${r.payments.length === 1 ? 'payment' : 'payments'}`}
        />
        <StatTile label="By bank" value={money(bankMinor)} />
        <StatTile label="From the drawer" value={money(cashMinor)} />
        <StatTile label="Credit notes" value={money(creditsMinor)} detail="No money moved" />
      </div>
      <Card role="region" aria-label="Payments" className="overflow-hidden">
        <CardHeader className="border-b">
          <CardTitle>Payments</CardTitle>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              {['Day', 'Supplier', 'Bill', 'Where', 'How', 'Reference', 'By'].map((h) => (
                <TableHead key={h}>{h}</TableHead>
              ))}
              <TableHead className="text-right">Amount</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {r.payments.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="py-4 text-center text-muted-foreground">
                  No supplier was paid on these days.
                </TableCell>
              </TableRow>
            ) : null}
            {r.payments.map((p) => (
              <TableRow key={p.id}>
                <TableCell>{day(p.day)}</TableCell>
                <TableCell>{p.supplierName}</TableCell>
                <TableCell>
                  <BillLink id={p.billId}>{p.billLabel}</BillLink>
                </TableCell>
                <TableCell>{p.locationName}</TableCell>
                <TableCell>{SUPPLIER_PAID_FROM[p.method]}</TableCell>
                <TableCell>{p.reference ?? '–'}</TableCell>
                <TableCell>{p.byName ?? '–'}</TableCell>
                <TableCell className="text-right tabular-nums">{money(p.amountMinor)}</TableCell>
              </TableRow>
            ))}
            {r.payments.length > 0 ? (
              <TableRow className="font-semibold">
                <TableCell colSpan={7}>Total</TableCell>
                <TableCell className="text-right tabular-nums">
                  {money(bankMinor + cashMinor)}
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </Card>
      {r.credits.length > 0 ? (
        <Card role="region" aria-label="Credit notes" className="overflow-hidden">
          <CardHeader className="border-b">
            <CardTitle>Credit notes</CardTitle>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                {['Day', 'Supplier', 'Bill', 'Where', 'Number', 'Reason', 'By'].map((h) => (
                  <TableHead key={h}>{h}</TableHead>
                ))}
                <TableHead className="text-right">Amount</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {r.credits.map((c) => (
                <TableRow key={c.id}>
                  <TableCell>{day(c.day)}</TableCell>
                  <TableCell>{c.supplierName}</TableCell>
                  <TableCell>
                    <BillLink id={c.billId}>{c.billLabel}</BillLink>
                  </TableCell>
                  <TableCell>{c.locationName}</TableCell>
                  <TableCell>{c.creditNumber ?? '–'}</TableCell>
                  <TableCell>{c.reason}</TableCell>
                  <TableCell>{c.byName ?? '–'}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(c.amountMinor)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      ) : null}
    </>
  );
}
