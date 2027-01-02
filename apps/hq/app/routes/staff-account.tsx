import type { StaffAccount } from '@tably/domain';
import {
  Button,
  Card,
  CardHeader,
  CardTitle,
  StatTile,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { useCallback } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { PageHeader, usePermissions } from '../components/bits';
import { AccountBills, AccountHistory } from '../components/credit-account';
import { MoveDebtDialog, WaitingTransfer } from '../components/credit-transfers';
import {
  AccountDialog,
  HoldButton,
  PayBackDialog,
  PaymentDialog,
  type Debtor,
} from '../components/customers';
import { useClock } from '../components/location-clock';
import { useQueryLink } from '../components/sales-report-bar';
import { WaitingWriteOff, WriteOffDialog } from '../components/write-offs';
import { apiOrThrow } from '../lib/api.server';
import { day, money } from '../lib/reports';
import { readLocationId } from '../lib/session.server';
import { staffCreditAction } from '../lib/staff-credit.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/staff-account';

export const meta: Route.MetaFunction = () => [{ title: 'Staff account · Tably HQ' }];
export const handle: PageHandle = { section: 'Staff · Staff credit', title: 'Staff account' };

export async function loader({ request, context, params }: Route.LoaderArgs) {
  const [account, locationId] = await Promise.all([
    apiOrThrow<StaffAccount>(context, `/staff-accounts/${encodeURIComponent(params.accountId)}`),
    readLocationId(request),
  ]);
  return { account, locationId };
}
export async function action({ request, context }: Route.ActionArgs) {
  return staffCreditAction(request, context);
}

export default function StaffAccountPage({ loaderData }: Route.ComponentProps) {
  const { account: a, locationId } = loaderData;
  const [params] = useSearchParams();
  const link = useQueryLink();
  const navigate = useNavigate();
  const clock = useClock();
  const mayPayOut = usePermissions().includes('customers:write_off');
  const closeTo = link({ pay: null });
  const close = useCallback(
    () => void navigate(closeTo, { replace: true, preventScrollReset: true }),
    [navigate, closeTo],
  );
  const debtor: Debtor = {
    id: a.id,
    name: a.name,
    today: a.today,
    owedMinor: a.owedMinor,
    bills: a.account.bills,
    locations: a.locations,
    notInSync: a.notInSync,
    wages: a.wages,
  };
  const owes = a.owedMinor > 0;
  const { held } = a.account;
  return (
    <div className="grid gap-3">
      <PageHeader
        actions={
          a.own ? null : (
            <>
              {a.left ? null : (
                <>
                  <AccountDialog
                    key={`${a.limitMinor}-${a.dueDays}`}
                    staff
                    customer={a}
                    start={a}
                    trigger={{ label: 'Limit…', opens: false }}
                  />
                  <HoldButton key={String(!!held)} staff id={a.id} name={a.name} held={!!held} />
                </>
              )}
              {owes ? (
                <>
                  <MoveDebtDialog staff from={a} others={a.others} dueOn={a.oldestDueOn} />
                  {a.writeOff.waiting.length === 0 ? (
                    <WriteOffDialog
                      id={a.id}
                      name={a.name}
                      owedMinor={a.owedMinor}
                      alone={a.writeOff.alone}
                    />
                  ) : null}
                  <Button asChild>
                    <Link to={link({ pay: '1' })} preventScrollReset>
                      Record a repayment
                    </Link>
                  </Button>
                </>
              ) : null}
              {a.owedMinor < 0 && mayPayOut ? (
                <PayBackDialog debtor={debtor} locationId={locationId} />
              ) : null}
            </>
          )
        }
      />
      <h2 className="text-title font-semibold">
        <Link to="/staff/credit" className="text-primary hover:underline">
          Staff credit
        </Link>{' '}
        <span className="text-muted-foreground">/</span> {a.name}
      </h2>
      {a.own ? (
        <p role="status" className="rounded-md bg-info-soft px-2 py-1.5 text-body text-info">
          This is your own account. Somebody else records what you pay back and changes the limit.
        </p>
      ) : null}
      {a.left ? (
        <p role="status" className="rounded-md bg-warning-soft px-2 py-1.5 text-body text-warning">
          {a.name} no longer works here. Nothing new goes on the account; what is owed can still be
          paid back.
        </p>
      ) : a.enabled ? null : (
        <p role="status" className="rounded-md bg-warning-soft px-2 py-1.5 text-body text-warning">
          Staff credit is off. Nothing new goes on the account; what is owed can still be paid back.
        </p>
      )}
      {a.hold ? (
        <p role="status" className="rounded-md bg-danger-soft px-2 py-1.5 text-body text-danger">
          {held
            ? `On hold since ${day(clock.isoDay(held.at))}, by ${held.byName}: ${held.reason}.`
            : 'On hold because a bill is late. It ends once the late bills are paid.'}{' '}
          No new bill goes on the account.
        </p>
      ) : null}
      {a.writeOff.waiting.map((w) => (
        <WaitingWriteOff key={w.id} request={w} />
      ))}
      {a.transfers
        .filter((t) => t.status === 'waiting')
        .map((t) => (
          <WaitingTransfer key={t.id} transfer={t} />
        ))}
      <div className="grid gap-2 md:grid-cols-3">
        <StatTile
          label={a.owedMinor < 0 ? 'In credit' : 'Owes'}
          value={money(Math.abs(a.owedMinor))}
          detail={
            a.lateMinor
              ? `${money(a.lateMinor)} of it late`
              : a.oldestDueOn
                ? `Due ${day(a.oldestDueOn)}`
                : 'Nothing due'
          }
        />
        <StatTile
          label="Limit"
          value={money(a.limitMinor)}
          detail={`Due after ${a.dueDays} days`}
        />
        <StatTile
          label="Opened"
          value={day(a.account.openedOn)}
          detail={`By ${a.account.openedByName}`}
        />
      </div>
      <Card role="region" aria-label="Bills" className="overflow-hidden">
        <CardHeader className="border-b">
          <CardTitle>Bills</CardTitle>
          <p className="text-body-sm text-muted-foreground">The oldest is paid first.</p>
        </CardHeader>
        <AccountBills bills={a.account.bills} />
      </Card>
      <Card
        role="region"
        aria-label="Repayments, transfers and write-offs"
        className="overflow-hidden"
      >
        <CardHeader className="border-b">
          <CardTitle>Repayments, transfers and write-offs</CardTitle>
        </CardHeader>
        <AccountHistory
          id={a.id}
          account={a.account}
          transfers={a.transfers}
          writeOffs={a.writeOff.waiting}
          readOnly={a.own}
        />
      </Card>
      <Card role="region" aria-label="Changes" className="overflow-hidden">
        <CardHeader className="border-b">
          <CardTitle>Changes</CardTitle>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>When</TableHead>
              <TableHead>Who</TableHead>
              <TableHead>What</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {a.changes.map((c, i) => (
              <TableRow key={i}>
                <TableCell className="whitespace-nowrap">{clock.dayTime(c.at)}</TableCell>
                <TableCell>{c.byName}</TableCell>
                <TableCell>{c.what}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
      {params.get('pay') && owes && !a.own ? (
        <PaymentDialog debtor={debtor} locationId={locationId} onClose={close} />
      ) : null}
    </div>
  );
}
