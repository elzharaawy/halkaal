import type { StaffAccountRow, StaffCredit } from '@tably/domain';
import {
  Button,
  Card,
  CardHeader,
  CardTitle,
  Modal,
  ModalContent,
  ModalTrigger,
  StatTile,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { Plus, Settings2 } from 'lucide-react';
import { useState } from 'react';
import { Link, useFetcher } from 'react-router';
import { AccountName } from '../components/account-name';
import {
  FormError,
  PageHeader,
  TextField,
  useDialogState,
  type ActionResult,
} from '../components/bits';
import { BooksCheck } from '../components/books-check';
import { AccountDialog, CreditPill, errorOf } from '../components/customers';
import { useClock } from '../components/location-clock';
import { DialogButtons } from '../components/money-bar';
import { loadStaffCredit, staffCreditAction } from '../lib/staff-credit.server';
import { money, day } from '../lib/reports';
import { toMajor } from '../lib/money';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/staff-credit';

export const meta: Route.MetaFunction = () => [{ title: 'Staff credit · Tably HQ' }];
export const handle: PageHandle = { section: 'Staff', title: 'Staff credit' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadStaffCredit(request, context);
}
export async function action({ request, context }: Route.ActionArgs) {
  return staffCreditAction(request, context);
}

function SettingsDialog({ list }: { list: StaffCredit }) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const { settings } = list;
  const [enabled, setEnabled] = useState(settings.enabled);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant={settings.enabled ? 'outline' : 'primary'}>
          <Settings2 aria-hidden /> {settings.enabled ? 'Settings…' : 'Turn on…'}
        </Button>
      </ModalTrigger>
      <ModalContent title="Staff credit settings" description="For all locations of this business.">
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="settings" />
          <input type="hidden" name="businessId" value={list.businessId} />
          <label className="flex items-start gap-1 text-body">
            <input
              type="checkbox"
              name="enabled"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="mt-0.25 size-2 accent-primary"
            />
            <span>
              Staff may put bills on an account of their own
              <span className="block text-body-sm text-muted-foreground">
                Only people you open an account for. Turned off again, nothing new goes on an
                account; what is owed can still be paid back.
              </span>
            </span>
          </label>
          <div className="grid gap-2 sm:grid-cols-2">
            <TextField
              id="staff-credit-limit"
              name="limit"
              label="Limit of a new account, in $"
              inputMode="decimal"
              defaultValue={toMajor(settings.limitMinor)}
              required
            />
            <TextField
              id="staff-credit-days"
              name="dueDays"
              label="Pays within (days)"
              inputMode="numeric"
              defaultValue={String(settings.dueDays)}
              required
            />
          </div>
          <FormError message={errorOf(fetcher.data)} />
          <DialogButtons busy={fetcher.state !== 'idle'}>Save</DialogButtons>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;
const none = <span className="text-muted-foreground">–</span>;

function Status({ row: r, today, on }: { row: StaffAccountRow; today: string; on: boolean }) {
  if (r.left) return <StatusPill tone="neutral">Closed</StatusPill>;
  if (!on && !r.hold) return <StatusPill tone="neutral">Off</StatusPill>;
  return <CreditPill credit={r} today={today} />;
}

export default function StaffCreditPage({ loaderData }: Route.ComponentProps) {
  const list = loaderData;
  const { tiles, settings } = list;
  const clock = useClock();
  const month = new Date(`${list.today}T12:00:00Z`).toLocaleDateString('en-US', {
    month: 'long',
    timeZone: 'UTC',
  });
  const account = list.owedOn ? <AccountName account={list.owedOn} /> : 'account 1060';
  const last = list.changes[0];
  return (
    <div className="grid gap-3">
      <PageHeader
        actions={
          list.accountTaken ? null : (
            <>
              <SettingsDialog key={JSON.stringify(settings)} list={list} />
              {settings.enabled ? (
                <AccountDialog
                  staff
                  businessId={list.businessId}
                  people={list.people.map((p) => ({
                    id: p.membershipId,
                    name: `${p.name} · ${p.roleName}`,
                  }))}
                  start={settings}
                  trigger={{
                    label: (
                      <>
                        <Plus aria-hidden /> Open an account…
                      </>
                    ),
                    variant: 'primary',
                    opens: true,
                  }}
                />
              ) : null}
            </>
          )
        }
      />
      <p className="text-body text-muted-foreground">
        Staff put a bill on their own account and pay it back. A manager approves every bill, and
        nobody approves their own.
      </p>
      {list.accountTaken ? (
        <p role="alert" className="rounded-md bg-warning-soft px-2 py-1.5 text-body text-warning">
          Your chart of accounts uses 1060 for something else, so staff credit cannot be turned on.
          Give that account another number first, under Finance &gt; Chart of accounts.
        </p>
      ) : null}
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Owed by staff"
          value={money(tiles.owedMinor)}
          detail={people(tiles.peopleOwing)}
        />
        <StatTile
          label="Late"
          value={money(tiles.lateMinor)}
          detail={`New accounts: after ${settings.dueDays} days`}
        />
        <StatTile
          label={`Paid back in ${month}`}
          value={money(tiles.paidThisMonthMinor)}
          detail={
            tiles.wagesThisMonthMinor
              ? `${money(tiles.wagesThisMonthMinor)} of it from wages`
              : 'None from wages'
          }
        />
        <StatTile
          label="Staff credit"
          value={settings.enabled ? 'On' : 'Off'}
          detail={
            last ? `Changed ${day(clock.isoDay(last.at))} by ${last.byName}` : 'Never turned on'
          }
        />
      </div>
      {list.accountTaken ? null : (
        <BooksCheck matches={list.matchesBooks}>
          {list.matchesBooks ? (
            <>
              What staff owe equals the {money(list.booksMinor)} on {account}
              {list.onOpenBillsMinor
                ? `, apart from ${money(list.onOpenBillsMinor)} on bills not closed yet`
                : ''}
              .
            </>
          ) : (
            <>
              {account} says {money(list.booksMinor)}, not{' '}
              {money(tiles.owedMinor - list.onOpenBillsMinor)}. Nothing has been changed; tell
              support.
            </>
          )}
        </BooksCheck>
      )}
      {settings.enabled && list.oldRelay.length ? (
        <p role="status" className="rounded-md bg-info-soft px-2 py-1.5 text-body text-info">
          <strong className="font-medium">Not at every venue.</strong> {list.oldRelay.join(', ')}:
          no bill goes on a staff account until the Relay there has version 0.1.11.
        </p>
      ) : null}
      <Card role="region" aria-label="Accounts" className="overflow-hidden">
        <CardHeader className="border-b">
          <CardTitle>Accounts</CardTitle>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Who</TableHead>
              <TableHead>Due next</TableHead>
              <TableHead>Last paid</TableHead>
              <TableHead className="text-right">Limit</TableHead>
              <TableHead className="text-right">Owes</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="py-4 text-center text-muted-foreground">
                  {settings.enabled
                    ? 'No accounts yet. Open one for somebody who works here.'
                    : 'Off. Nobody on the staff can put a bill on an account.'}
                </TableCell>
              </TableRow>
            ) : null}
            {list.rows.map((r) => (
              <TableRow key={r.id} className="tabular-nums">
                <TableCell>
                  <Link
                    to={`/staff/credit/${r.id}`}
                    className="font-medium text-primary hover:underline"
                  >
                    {r.name}
                  </Link>
                  <span className="block text-body-sm text-muted-foreground">
                    {r.left ? 'No longer works here' : r.roleName}
                    {r.own ? ' · You' : ''}
                  </span>
                </TableCell>
                <TableCell>{r.oldestDueOn ? day(r.oldestDueOn) : none}</TableCell>
                <TableCell>{r.lastPaymentOn ? day(r.lastPaymentOn) : none}</TableCell>
                <TableCell className="text-right">{money(r.limitMinor)}</TableCell>
                <TableCell className="text-right font-medium">{money(r.owedMinor)}</TableCell>
                <TableCell>
                  <Status row={r} today={list.today} on={settings.enabled} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
      {list.changes.length ? (
        <Card role="region" aria-label="Changes of the settings" className="overflow-hidden">
          <CardHeader className="border-b">
            <CardTitle>Changes of the settings</CardTitle>
          </CardHeader>
          <Table>
            <TableBody>
              {list.changes.map((c) => (
                <TableRow key={c.at}>
                  <TableCell className="whitespace-nowrap">{clock.dayTime(c.at)}</TableCell>
                  <TableCell>{c.byName}</TableCell>
                  <TableCell>{c.what}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      ) : null}
    </div>
  );
}
