import {
  CREDIT_FILTER_LABEL,
  CREDIT_FILTERS,
  type CreditSettings,
  type CustomerDetail,
  type Customers,
} from '@tably/domain';
import {
  Button,
  Card,
  Modal,
  ModalContent,
  ModalTrigger,
  StatTile,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { AlertTriangle, Plus, Settings2 } from 'lucide-react';
import { useCallback, useState } from 'react';
import { Link, useFetcher, useNavigate, useSearchParams } from 'react-router';
import { AccountName } from '../components/account-name';
import {
  FormError,
  PageHeader,
  TextField,
  useDialogState,
  useViewer,
  type ActionResult,
} from '../components/bits';
import {
  AccountDialog,
  CreditPill,
  CustomerTabs,
  debtorOf,
  FilterChips,
  PaymentDialog,
} from '../components/customers';
import { ExportMenu } from '../components/export-menu';
import { ListSearch } from '../components/list-search';
import { DialogButtons } from '../components/money-bar';
import { useQueryLink } from '../components/sales-report-bar';
import { apiOrThrow } from '../lib/api.server';
import { customerAction, loadGuestCredit } from '../lib/customers.server';
import { formatMoney, toMajor } from '../lib/money';
import { day } from '../lib/reports';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/guest-credit';

export const meta: Route.MetaFunction = () => [{ title: 'Guest credit · Tably HQ' }];
export const handle: PageHandle = { section: 'Customers', title: 'Guest credit' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const page = await loadGuestCredit(request, context);
  const pay = new URL(request.url).searchParams.get('pay');
  const [everybody, paying] = await Promise.all([
    apiOrThrow<Customers>(context, `/businesses/${page.list.businessId}/customers?all=1`),
    pay && /^[0-9a-f-]{36}$/.test(pay)
      ? apiOrThrow<CustomerDetail>(context, `/customers/${pay}`)
      : null,
  ]);
  return {
    ...page,
    /** Customers without an account, to open one for. */
    others: everybody.rows.filter((c) => !c.credit).map((c) => ({ id: c.id, name: c.name })),
    paying,
  };
}
export async function action({ request, context }: Route.ActionArgs) {
  return customerAction(request, context);
}

function SettingsDialog({
  businessId,
  settings,
}: {
  businessId: string;
  settings: CreditSettings;
}) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const [auto, setAuto] = useState(settings.holdDays !== null);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline">
          <Settings2 aria-hidden /> Settings
        </Button>
      </ModalTrigger>
      <ModalContent title="Guest credit settings" description="For all accounts of this business.">
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="settings" />
          <input type="hidden" name="id" value={businessId} />
          <label className="flex items-start gap-1 text-body">
            <input
              type="checkbox"
              name="autoHold"
              checked={auto}
              onChange={(e) => setAuto(e.target.checked)}
              className="mt-0.25 size-2 accent-primary"
            />
            <span>
              Put late accounts on hold
              <span className="block text-body-sm text-muted-foreground">
                New bills then need a manager&rsquo;s PIN until the late bills are paid.
              </span>
            </span>
          </label>
          {auto ? (
            <TextField
              id="credit-hold-days"
              name="holdDays"
              label="On hold when a bill is this many days late"
              inputMode="numeric"
              defaultValue={String(settings.holdDays ?? 30)}
              required
            />
          ) : null}
          <div className="grid gap-2 sm:grid-cols-2">
            <TextField
              id="credit-limit"
              name="limit"
              label="Limit of a new account, in $"
              inputMode="decimal"
              defaultValue={toMajor(settings.limitMinor)}
              required
            />
            <TextField
              id="credit-days"
              name="dueDays"
              label="Pays within (days)"
              inputMode="numeric"
              defaultValue={String(settings.dueDays)}
              required
            />
          </div>
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <DialogButtons busy={fetcher.state !== 'idle'}>Save</DialogButtons>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
const orDash = (minor: number) =>
  minor === 0 ? <span className="text-muted-foreground">–</span> : formatMoney(minor);

export default function GuestCreditPage({ loaderData }: Route.ComponentProps) {
  const { list, filter, q, others, paying, locationId } = loaderData;
  const [params] = useSearchParams();
  const link = useQueryLink();
  const navigate = useNavigate();
  const wide = useViewer().locationId === null;
  const { tiles } = list;
  const closeTo = link({ pay: null });
  const close = useCallback(
    () => void navigate(closeTo, { replace: true, preventScrollReset: true }),
    [navigate, closeTo],
  );
  const total = list.rows.reduce((n, r) => n + r.owedMinor, 0);
  const query = new URLSearchParams(params);
  query.delete('pay');
  return (
    <div className="grid gap-3">
      <PageHeader
        actions={
          <>
            {wide ? (
              <SettingsDialog
                key={JSON.stringify(list.settings)}
                businessId={list.businessId}
                settings={list.settings}
              />
            ) : null}
            <ExportMenu path="/guest-credit/export" query={query.toString()} report={null} />
            {wide ? (
              <AccountDialog
                key={`${list.settings.limitMinor}-${list.settings.dueDays}`}
                people={others}
                start={list.settings}
                trigger={{
                  label: (
                    <>
                      <Plus aria-hidden /> Open an account
                    </>
                  ),
                  variant: 'primary',
                  opens: true,
                }}
              />
            ) : null}
          </>
        }
      />
      <CustomerTabs />
      {tiles.overLimit > 0 ? (
        <p
          role="status"
          className="flex flex-wrap items-center gap-1 rounded-md bg-danger-soft px-1.5 py-1 text-body text-danger"
        >
          <AlertTriangle className="size-2 shrink-0" aria-hidden />
          {count(tiles.overLimit, 'account')} over the limit. A manager let it through, or two
          locations put bills on it while one was offline.
          {filter === 'over' ? null : (
            <Link to={link({ filter: 'over', q: null })} className="font-medium underline">
              Show {tiles.overLimit === 1 ? 'it' : 'them'}
            </Link>
          )}
        </p>
      ) : null}
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Owed to you"
          value={formatMoney(tiles.owedMinor)}
          detail={`${count(tiles.accountsOwing, 'account')} with a balance`}
        >
          {list.owedOn ? (
            <p className="text-body-sm text-muted-foreground">
              On <AccountName account={list.owedOn} />
            </p>
          ) : null}
        </StatTile>
        <StatTile
          label="Late"
          value={formatMoney(tiles.lateMinor)}
          detail={count(tiles.accountsLate, 'account')}
        />
        <StatTile
          label="Paid this month"
          value={formatMoney(tiles.paidThisMonthMinor)}
          detail="Not a sale: that was counted with the bill"
        />
        <StatTile
          label="Put on credit this month"
          value={formatMoney(tiles.chargedThisMonthMinor)}
          detail="Tax included, after refunds"
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <FilterChips
          label="Show"
          value={filter}
          first="owing"
          options={CREDIT_FILTERS.map((f) => ({ value: f, label: CREDIT_FILTER_LABEL[f] }))}
        />
        <ListSearch id="credit-search" label="Search accounts" placeholder="Find an account" />
      </div>
      <Card className="overflow-x-auto p-0">
        <Table aria-label="Guest credit accounts">
          <TableHeader>
            <TableRow>
              <TableHead>Account</TableHead>
              <TableHead className="text-right">Not due yet</TableHead>
              <TableHead className="text-right">1–30 days late</TableHead>
              <TableHead className="text-right">Over 30 days late</TableHead>
              <TableHead className="text-right">Owes</TableHead>
              <TableHead className="text-right">Limit</TableHead>
              <TableHead>Last payment</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>
                <span className="sr-only">Record payment</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={9} className="py-4 text-center text-muted-foreground">
                  {q
                    ? 'No account matches this search.'
                    : filter === 'all'
                      ? 'No accounts yet. Open one for a customer you trust to pay later.'
                      : filter === 'owing'
                        ? 'Nobody owes anything.'
                        : 'None.'}
                </TableCell>
              </TableRow>
            ) : null}
            {list.rows.map((r) => (
              <TableRow key={r.customerId} className="tabular-nums">
                <TableCell>
                  <Link
                    to={`/customers/${r.customerId}?tab=credit`}
                    className="font-medium hover:underline"
                  >
                    {r.name}
                  </Link>
                  <span className="block text-body-sm text-muted-foreground">
                    {count(r.openBills, 'bill')}
                  </span>
                </TableCell>
                <TableCell className="text-right">{orDash(r.notDueMinor)}</TableCell>
                <TableCell className="text-right">{orDash(r.lateMinor)}</TableCell>
                <TableCell className={r.veryLateMinor ? 'text-right text-danger' : 'text-right'}>
                  {orDash(r.veryLateMinor)}
                </TableCell>
                <TableCell className="text-right font-medium">{formatMoney(r.owedMinor)}</TableCell>
                <TableCell className="text-right">{formatMoney(r.limitMinor)}</TableCell>
                <TableCell className="whitespace-nowrap">
                  {r.lastPaymentOn ? (
                    day(r.lastPaymentOn)
                  ) : (
                    <span className="text-muted-foreground">None yet</span>
                  )}
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  <CreditPill credit={r} today={list.today} />
                </TableCell>
                <TableCell className="text-right">
                  {r.owedMinor > 0 ? (
                    <Button asChild variant="outline" size="sm">
                      <Link
                        to={link({ pay: r.customerId })}
                        preventScrollReset
                        aria-label={`Record payment of ${r.name}`}
                      >
                        Record payment
                      </Link>
                    </Button>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {list.matchesBooks ? (
          <p className="text-body-sm text-muted-foreground">
            What is owed equals the account &ldquo;Owed by guests&rdquo; on the balance sheet
            {list.onOpenBillsMinor
              ? `, apart from ${formatMoney(list.onOpenBillsMinor)} on bills not closed yet`
              : ''}
            . An account on hold takes new bills only with a manager&rsquo;s PIN.
          </p>
        ) : (
          <p role="alert" className="text-body-sm text-danger">
            The books say {formatMoney(list.booksMinor)}, not{' '}
            {formatMoney(tiles.owedMinor - list.onOpenBillsMinor)}. Check Relay sync problems, or
            tell support.
          </p>
        )}
        <p className="font-semibold tabular-nums">Total {formatMoney(total)}</p>
      </div>
      {paying ? (
        <PaymentDialog
          key={paying.id}
          debtor={debtorOf(paying)}
          locationId={locationId}
          onClose={close}
        />
      ) : null}
    </div>
  );
}
