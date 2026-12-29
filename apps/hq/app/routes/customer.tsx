import {
  CREDIT_PAYMENT_LABEL,
  CREDIT_PAYOUT_LABEL,
  METHOD_LABEL,
  type CreditBillView,
  type CreditEntryView,
  type CustomerDetail,
} from '@tably/domain';
import {
  Button,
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
  TabNav,
  tabNavItemActiveClass,
  tabNavItemClass,
} from '@tably/ui';
import { useCallback, type ReactNode } from 'react';
import { Link, redirect, useNavigate, useSearchParams } from 'react-router';
import { AccountName } from '../components/account-name';
import { PageHeader, usePermissions, useViewer } from '../components/bits';
import {
  AccountDialog,
  CreditPill,
  CustomerForm,
  DeleteCustomer,
  HoldButton,
  PayBackDialog,
  PaymentDialog,
} from '../components/customers';
import { WaitingWriteOff, WriteOffDialog } from '../components/write-offs';
import { UndoCell, undoneClass } from '../components/money-bar';
import { OrderLink } from '../components/order-panel';
import { useQueryLink } from '../components/sales-report-bar';
import { useClock } from '../components/location-clock';
import { apiOrThrow } from '../lib/api.server';
import { customerAction, loadCustomer } from '../lib/customers.server';
import { formatMoney } from '../lib/money';
import { day } from '../lib/reports';
import type { GuestCredit } from '@tably/domain';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/customer';

export const meta: Route.MetaFunction = () => [{ title: 'Customer · Tably HQ' }];
export const handle: PageHandle = { section: 'Customers', title: 'Customer' };

export async function loader({ request, context, params }: Route.LoaderArgs) {
  const page = await loadCustomer(request, context, params.customerId);
  // The copy an old link names was merged: on to the customer that was kept.
  if (page.customer.id !== params.customerId) throw redirect(`/customers/${page.customer.id}`);
  // What a new account starts with.
  const settings = page.customer.credit
    ? null
    : (
        await apiOrThrow<GuestCredit>(
          context,
          `/businesses/${page.customer.businessId}/guest-credit`,
        )
      ).settings;
  return { ...page, settings };
}
export async function action({ request, context }: Route.ActionArgs) {
  return customerAction(request, context);
}

const TABS = [
  { key: 'bills', label: 'Bills' },
  { key: 'credit', label: 'Guest credit' },
  { key: 'favorites', label: 'Favorites' },
] as const;
type Tab = (typeof TABS)[number]['key'];

const dash = <span className="text-muted-foreground">–</span>;
function Empty({ span, children }: { span: number; children: ReactNode }) {
  return (
    <TableRow>
      <TableCell colSpan={span} className="py-4 text-center text-muted-foreground">
        {children}
      </TableCell>
    </TableRow>
  );
}

function Bills({ customer: c }: { customer: CustomerDetail }) {
  return (
    <>
      <Table aria-label="Bills">
        <TableHeader>
          <TableRow>
            <TableHead>Day</TableHead>
            <TableHead>Bill</TableHead>
            <TableHead>Where</TableHead>
            <TableHead className="text-right">Discount</TableHead>
            <TableHead className="text-right">Total</TableHead>
            <TableHead>Paid with</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {c.bills.length === 0 ? (
            <Empty span={6}>No bills yet. Staff add a customer to a bill on the terminal.</Empty>
          ) : null}
          {c.bills.map((b) => (
            <TableRow key={b.orderId} className="tabular-nums">
              <TableCell className="whitespace-nowrap">{day(b.day)}</TableCell>
              <TableCell>
                <OrderLink id={b.orderId}>#{b.orderNumber}</OrderLink>
              </TableCell>
              <TableCell>{b.locationName}</TableCell>
              <TableCell className="text-right">
                {b.discountMinor ? `−${formatMoney(b.discountMinor)}` : dash}
              </TableCell>
              <TableCell className="text-right">
                {formatMoney(b.totalMinor)}
                {b.refundedMinor ? (
                  <span className="block text-body-sm text-danger">
                    −{formatMoney(b.refundedMinor)} refunded
                  </span>
                ) : null}
              </TableCell>
              <TableCell>
                <span className="flex flex-wrap gap-0.5">
                  {b.paidWith.map((m) => (
                    <StatusPill key={m} tone={m === METHOD_LABEL.account ? 'warning' : 'neutral'}>
                      {m}
                    </StatusPill>
                  ))}
                </span>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {c.visits > c.bills.length ? (
        <p className="border-t px-2 py-1.5 text-body-sm text-muted-foreground">
          The latest {c.bills.length} of {c.visits} bills.
        </p>
      ) : null}
    </>
  );
}

const dueText = (b: CreditBillView) =>
  b.leftMinor === 0 ? (
    'Paid'
  ) : b.daysLate > 0 ? (
    <span className="text-danger">
      {day(b.dueOn)}, {b.daysLate} {b.daysLate === 1 ? 'day' : 'days'} late
    </span>
  ) : (
    day(b.dueOn)
  );

const ENTRY_NOUN = { payment: 'payment', write_off: 'write-off', payout: 'payout' } as const;
function entryLabel(e: CreditEntryView): string {
  if (e.kind === 'write_off') return 'Written off';
  if (e.kind === 'payout')
    return `Paid back: ${e.method === 'cash' ? 'cash' : CREDIT_PAYOUT_LABEL.bank.toLowerCase()}`;
  return e.method
    ? CREDIT_PAYMENT_LABEL[e.method].replace(', into the open drawer', '')
    : 'Payment';
}

function Credit({ customer: c }: { customer: CustomerDetail }) {
  const clock = useClock();
  const permissions = usePermissions();
  const wide = useViewer().locationId === null;
  if (!c.account)
    return (
      <p className="px-2 py-4 text-center text-muted-foreground">
        No account. They pay each bill when they leave.
      </p>
    );
  const bills = c.account.bills;
  return (
    <>
      <Table aria-label="Bills and invoices on the account">
        <TableHeader>
          <TableRow>
            <TableHead>Bill or invoice</TableHead>
            <TableHead>Where</TableHead>
            <TableHead>Due</TableHead>
            <TableHead className="text-right">On the account</TableHead>
            <TableHead className="text-right">Left to pay</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {bills.length === 0 ? <Empty span={5}>Nothing was put on it yet.</Empty> : null}
          {bills.map((b) => (
            <TableRow key={b.orderId ?? b.invoice?.id} className="tabular-nums">
              <TableCell className="whitespace-nowrap">
                {b.invoice ? (
                  <Link to={`/invoices/${b.invoice.id}`} className="text-primary hover:underline">
                    {b.invoice.number}
                  </Link>
                ) : (
                  <OrderLink id={b.orderId}>#{b.orderNumber}</OrderLink>
                )}
                , {day(b.day)}
                {b.approvedByName ? (
                  <span className="block text-body-sm text-muted-foreground">
                    Approved by {b.approvedByName}
                  </span>
                ) : null}
              </TableCell>
              <TableCell>{b.locationName}</TableCell>
              <TableCell>{dueText(b)}</TableCell>
              <TableCell className="text-right">
                {formatMoney(b.chargedMinor)}
                {b.refundedMinor ? (
                  <span className="block text-body-sm text-muted-foreground">
                    −{formatMoney(b.refundedMinor)} {b.invoice ? 'by credit note' : 'refunded'}
                  </span>
                ) : null}
              </TableCell>
              <TableCell className="text-right">{formatMoney(b.leftMinor)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <h3 className="border-t px-2 pb-1 pt-2 text-body font-medium">
        Payments, write-offs and credit paid back
      </h3>
      <Table aria-label="Payments and write-offs">
        <TableHeader>
          <TableRow>
            <TableHead>Day</TableHead>
            <TableHead>What</TableHead>
            <TableHead>By</TableHead>
            <TableHead className="text-right">Amount</TableHead>
            <TableHead>
              <span className="sr-only">Undo</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {c.account.entries.length + c.writeOff.waiting.length === 0 ? (
            <Empty span={5}>None yet.</Empty>
          ) : null}
          {c.writeOff.waiting.map((w) => (
            <TableRow key={w.id} className="tabular-nums text-muted-foreground">
              <TableCell className="whitespace-nowrap">{day(clock.isoDay(w.askedAt))}</TableCell>
              <TableCell>
                Write-off asked for
                <span className="block text-body-sm">Not counted yet</span>
              </TableCell>
              <TableCell>{w.askedByName}</TableCell>
              <TableCell className="text-right">{formatMoney(w.amountMinor)}</TableCell>
              <TableCell />
            </TableRow>
          ))}
          {c.account.entries.map((e) => (
            <TableRow key={e.id} className={cn('tabular-nums', undoneClass(e.undone))}>
              <TableCell className="whitespace-nowrap">{day(e.entryDate)}</TableCell>
              <TableCell>
                {entryLabel(e)}
                <span className="block text-body-sm text-muted-foreground">
                  {[e.reference, e.reason, e.locationName].filter(Boolean).join(' · ')}
                </span>
              </TableCell>
              <TableCell>{e.byName}</TableCell>
              <TableCell className="text-right">{formatMoney(e.amountMinor)}</TableCell>
              <TableCell className="text-right">
                <UndoCell
                  undone={e.undone}
                  path={`/guest-credit-entries/${e.id}`}
                  what={`the ${ENTRY_NOUN[e.kind]} of ${formatMoney(e.amountMinor)}`}
                  canManage={
                    e.kind === 'payment' || (wide && permissions.includes('customers:write_off'))
                  }
                />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </>
  );
}

function Favorites({ customer: c }: { customer: CustomerDetail }) {
  return (
    <Table aria-label="Favorites">
      <TableHeader>
        <TableRow>
          <TableHead>Item</TableHead>
          <TableHead className="text-right">Ordered</TableHead>
          <TableHead className="text-right">On bills</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {c.favorites.length === 0 ? <Empty span={3}>Nothing yet.</Empty> : null}
        {c.favorites.map((f) => (
          <TableRow key={f.name} className="tabular-nums">
            <TableCell>{f.name}</TableCell>
            <TableCell className="text-right">{f.quantity}</TableCell>
            <TableCell className="text-right">{f.bills}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-2 text-body">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-right tabular-nums">{children}</dd>
    </div>
  );
}

export default function CustomerPage({ loaderData }: Route.ComponentProps) {
  const clock = useClock();
  const { customer: c, locationId, settings } = loaderData;
  const [params] = useSearchParams();
  const link = useQueryLink();
  const navigate = useNavigate();
  const permissions = usePermissions();
  const wide = useViewer().locationId === null;
  const canSeeStatement = wide && permissions.includes('reports:customer_ledger');
  const tab: Tab = TABS.find((t) => t.key === params.get('tab'))?.key ?? 'bills';
  const closeTo = link({ pay: null });
  const close = useCallback(
    () => void navigate(closeTo, { replace: true, preventScrollReset: true }),
    [navigate, closeTo],
  );
  const { credit, account } = c;
  const owed = credit?.owedMinor ?? 0;
  const used = credit?.limitMinor
    ? Math.min(100, Math.max(0, (owed * 100) / credit.limitMinor))
    : 0;
  return (
    <div className="grid gap-3">
      <PageHeader
        actions={
          <>
            <CustomerForm
              key={JSON.stringify([
                [c.name, c.phone, c.email, c.note, c.isCompany, c.offersOkOn],
                [c.billingAddress, c.taxNumber, c.exempt],
              ])}
              businessId={c.businessId}
              customer={c}
            />
            {account && canSeeStatement ? (
              <Button asChild variant="outline">
                <Link to={`/customers/${c.id}/statement`}>Statement</Link>
              </Button>
            ) : null}
            {permissions.includes('quotations:manage') ? (
              <Button asChild variant="outline">
                <Link to={`/quotations/new?customer=${c.id}`}>New quotation</Link>
              </Button>
            ) : null}
            {account && permissions.includes('invoices:manage') ? (
              <Button asChild variant="outline">
                <Link to={`/invoices/new?customer=${c.id}`}>New invoice</Link>
              </Button>
            ) : null}
            {owed > 0 ? (
              <Button asChild>
                <Link to={link({ pay: '1' })} preventScrollReset>
                  Record payment
                </Link>
              </Button>
            ) : null}
          </>
        }
      />
      <h2 className="text-title font-semibold">
        <Link to="/customers" className="text-primary hover:underline">
          Customers
        </Link>{' '}
        <span className="text-muted-foreground">/</span> {c.name}
      </h2>
      {c.writeOff.waiting.map((w) => (
        <WaitingWriteOff key={w.id} request={w} />
      ))}
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Visits"
          value={String(c.visits)}
          detail={c.lastVisitOn ? `Last ${day(c.lastVisitOn)}` : 'None yet'}
        />
        <StatTile
          label="Spent"
          value={formatMoney(c.spentMinor)}
          detail="At the till, before tax, after refunds"
        />
        <StatTile
          label="Average bill"
          value={c.visits ? formatMoney(Math.round(c.spentMinor / c.visits)) : '–'}
          detail="Before tax"
        />
        <StatTile
          label={owed < 0 ? 'In credit' : 'Owes'}
          value={formatMoney(Math.abs(owed))}
          detail={
            credit
              ? owed > credit.limitMinor
                ? `${formatMoney(owed - credit.limitMinor)} over a ${formatMoney(credit.limitMinor)} limit`
                : `${formatMoney(credit.limitMinor - owed)} left of a ${formatMoney(credit.limitMinor)} limit`
              : 'No account'
          }
        />
      </div>
      <div className="grid items-start gap-2 lg:grid-cols-[minmax(0,1fr)_348px]">
        <Card className="overflow-hidden p-0">
          <div className="px-2 pt-1">
            <TabNav label="Customer">
              {TABS.map((t) => (
                <Link
                  key={t.key}
                  to={link({ tab: t.key === 'bills' ? null : t.key })}
                  preventScrollReset
                  aria-current={t.key === tab ? 'page' : undefined}
                  className={cn(tabNavItemClass, t.key === tab && tabNavItemActiveClass)}
                >
                  {t.label}
                </Link>
              ))}
            </TabNav>
          </div>
          {tab === 'bills' ? <Bills customer={c} /> : null}
          {tab === 'credit' ? <Credit customer={c} /> : null}
          {tab === 'favorites' ? <Favorites customer={c} /> : null}
        </Card>
        <div className="grid gap-2">
          <Card>
            <CardHeader>
              <CardTitle>Contact</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-1.5">
              <dl className="grid gap-1">
                <Fact label="Phone">{c.phone ?? 'None'}</Fact>
                <Fact label="E-mail">{c.email ?? 'None'}</Fact>
                <Fact label="Offers by e-mail">
                  {c.offersOkOn ? `Yes, since ${day(c.offersOkOn)}` : 'No'}
                </Fact>
                {c.billingAddress ? (
                  <Fact label="Billing address">
                    <span className="whitespace-pre-line">{c.billingAddress}</span>
                  </Fact>
                ) : null}
                {c.taxNumber ? <Fact label="Tax number">{c.taxNumber}</Fact> : null}
                {c.exempt ? (
                  <Fact label="Pays no sales tax">
                    {c.exempt.reason}, {c.exempt.certificate}
                    <span className="block text-body-sm text-muted-foreground">
                      Set by {c.exempt.byName}, {day(clock.isoDay(c.exempt.at))}
                    </span>
                  </Fact>
                ) : null}
                <Fact label="Added">
                  {day(c.since)} by {c.addedByName}
                </Fact>
                {c.mergedFrom.map((m) => (
                  <Fact key={m.at} label="Merged in">
                    {m.name}, {day(clock.isoDay(m.at))}, by {m.byName}
                  </Fact>
                ))}
              </dl>
              <div className="border-t pt-1">
                <h3 className="text-body-sm text-muted-foreground">Note</h3>
                <p className="whitespace-pre-line text-body">{c.note ?? 'None'}</p>
                <p className="text-body-sm text-muted-foreground">
                  Do not write health details here.
                </p>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle>Guest credit</CardTitle>
              {credit ? <CreditPill credit={credit} today={c.today} /> : null}
            </CardHeader>
            <CardContent className="grid gap-1.5">
              {credit ? (
                <>
                  <div
                    role="progressbar"
                    aria-label="Limit used"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(used)}
                    className="h-1 overflow-hidden rounded-full bg-muted"
                  >
                    <div
                      className={cn('h-full', credit.overLimit ? 'bg-danger' : 'bg-primary')}
                      style={{ width: `${used}%` }}
                    />
                  </div>
                  <dl className="grid gap-1">
                    {c.owedOn ? (
                      <Fact label="Account">
                        <AccountName account={c.owedOn} />
                      </Fact>
                    ) : null}
                    <Fact label={owed < 0 ? 'In credit' : 'Owes'}>
                      {formatMoney(Math.abs(owed))}
                    </Fact>
                    <Fact label="Limit">{formatMoney(credit.limitMinor)}</Fact>
                    <Fact label="Pays within">{credit.dueDays} days</Fact>
                  </dl>
                  {credit.hold ? (
                    <p className="rounded-md bg-danger-soft px-1.5 py-1 text-body-sm text-danger">
                      {account?.held
                        ? `On hold since ${day(clock.isoDay(account.held.at))}, by ${account.held.byName}: ${account.held.reason}`
                        : 'On hold because a bill is late. It ends once the late bills are paid.'}{' '}
                      New bills need a manager&rsquo;s PIN.
                    </p>
                  ) : null}
                  <div className="flex flex-wrap gap-1">
                    {wide ? (
                      <>
                        <AccountDialog
                          key={`${credit.limitMinor}-${credit.dueDays}`}
                          customer={c}
                          start={credit}
                          trigger={{ label: 'Change limit', opens: false }}
                        />
                        <HoldButton
                          key={String(!!account?.held)}
                          id={c.id}
                          name={c.name}
                          held={!!account?.held}
                        />
                      </>
                    ) : null}
                    {/* Also at one venue: somebody else has to agree. */}
                    {owed > 0 && c.writeOff.waiting.length === 0 ? (
                      <WriteOffDialog
                        id={c.id}
                        name={c.name}
                        owedMinor={owed}
                        alone={c.writeOff.alone}
                      />
                    ) : null}
                    {wide && owed < 0 && permissions.includes('customers:write_off') ? (
                      <PayBackDialog customer={c} locationId={locationId} />
                    ) : null}
                  </div>
                </>
              ) : (
                <>
                  <p className="text-body text-muted-foreground">
                    No account: they pay each bill when they leave.
                  </p>
                  {wide && settings ? (
                    <div>
                      <AccountDialog
                        customer={c}
                        start={settings}
                        trigger={{ label: 'Open an account', opens: true }}
                      />
                    </div>
                  ) : null}
                </>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
      {wide ? (
        <div className="flex flex-wrap items-center gap-1 text-body-sm text-muted-foreground">
          Is this person listed twice? Merge the other copy into this one.
          <Button asChild variant="ghost" size="sm">
            <Link to={`/customers/${c.id}/merge`}>Merge a copy</Link>
          </Button>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-1 text-body-sm text-muted-foreground">
        If they ask you to delete them: the name and contact go, the bills and amounts stay in the
        books, and issued invoices keep what is printed on them. Possible once nothing is owed.
        <DeleteCustomer id={c.id} name={c.name} owedMinor={owed} />
      </div>
      {params.get('pay') ? (
        <PaymentDialog customer={c} locationId={locationId} onClose={close} />
      ) : null}
    </div>
  );
}
