import {
  CREDIT_PAYMENT_LABEL,
  CREDIT_PAYOUT_LABEL,
  type CreditAccountView,
  type CreditBillView,
  type CreditEntryView,
  type CreditTransfer,
  type WriteOffRequest,
} from '@tably/domain';
import { cn, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@tably/ui';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { formatMoney } from '../lib/money';
import { day } from '../lib/reports';
import { usePermissions, useViewer } from './bits';
import { debtLabel } from './customers';
import { useClock } from './location-clock';
import { UndoCell, undoneClass } from './money-bar';
import { OrderLink } from './order-panel';

/** What is on an account, and what was done with it: on a customer's page and on that of somebody on the staff. */

/** The page of whoever owes, for people who may open it; staff are said to be staff. */
export function DebtorLink({
  id,
  name,
  staff,
}: {
  /** Null: a customer deleted on request. */
  id: string | null;
  name: string;
  staff: boolean;
}) {
  const permissions = usePermissions();
  const may = permissions.includes(staff ? 'staff_credit:manage' : 'customers:manage');
  return (
    <>
      {id && may ? (
        <Link
          to={staff ? `/staff/credit/${id}` : `/customers/${id}?tab=credit`}
          className="font-medium text-primary hover:underline"
        >
          {name}
        </Link>
      ) : (
        name
      )}
      {staff ? <span className="block text-body-sm text-muted-foreground">Staff</span> : null}
    </>
  );
}

function Empty({ span, children }: { span: number; children: ReactNode }) {
  return (
    <TableRow>
      <TableCell colSpan={span} className="py-4 text-center text-muted-foreground">
        {children}
      </TableCell>
    </TableRow>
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

export function AccountBills({ bills }: { bills: readonly CreditBillView[] }) {
  return (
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
        {bills.map((b, i) => (
          <TableRow key={b.orderId ?? b.invoice?.id ?? `moved-${i}`} className="tabular-nums">
            <TableCell className="whitespace-nowrap">
              {b.invoice ? (
                <Link to={`/invoices/${b.invoice.id}`} className="text-primary hover:underline">
                  {debtLabel(b)}
                </Link>
              ) : b.movedFrom === null ? (
                <OrderLink id={b.orderId}>{debtLabel(b)}</OrderLink>
              ) : (
                `Moved from ${b.movedFrom}`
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
  );
}

const ENTRY_NOUN = { payment: 'payment', write_off: 'write-off', payout: 'payout' } as const;
function entryLabel(e: CreditEntryView): string {
  if (e.kind === 'write_off') return 'Written off';
  if (e.kind === 'payout')
    return `Paid back: ${e.method === 'cash' ? 'cash' : CREDIT_PAYOUT_LABEL.bank.toLowerCase()}`;
  if (e.method === 'wages') return 'From wages';
  return e.method
    ? CREDIT_PAYMENT_LABEL[e.method].replace(', into the open drawer', '')
    : 'Payment';
}

const subText = (e: CreditEntryView) =>
  e.payRun
    ? `Pay run ${day(e.payRun.from)} – ${day(e.payRun.to)}`
    : [e.reference, e.reason, e.locationName].filter(Boolean).join(' · ');

/** Payments, write-offs, credit paid back and debts moved, newest first; what waits for a second person on top. */
export function AccountHistory({
  id,
  account,
  transfers,
  writeOffs,
  readOnly = false,
}: {
  id: string;
  account: CreditAccountView;
  transfers: readonly CreditTransfer[];
  /** Asked for, not agreed to yet. */
  writeOffs: readonly WriteOffRequest[];
  /** One's own account: nothing to undo here. */
  readOnly?: boolean;
}) {
  const clock = useClock();
  const permissions = usePermissions();
  const wide = useViewer().locationId === null;
  const may = (permission: string) =>
    !readOnly && wide && (permissions as readonly string[]).includes(permission);
  const waiting = [
    ...writeOffs.map((w) => ({ ...w, what: 'Write-off asked for' })),
    ...transfers
      .filter((t) => t.status === 'waiting')
      .map((t) => ({
        ...t,
        what:
          t.from.id === id
            ? `Asked to move to ${t.to.name}`
            : `Asked to move here from ${t.from.name}`,
      })),
  ];
  const done = [
    ...account.entries.map((e) => ({
      id: e.id,
      on: e.entryDate,
      undone: e.undone,
      what: entryLabel(e),
      sub: subText(e),
      by: e.byName,
      askedBy: null,
      // Paying credit back is the one of these that adds to what is owed.
      takesOff: e.kind !== 'payout',
      amountMinor: e.amountMinor,
      undo: {
        path: `/guest-credit-entries/${e.id}`,
        what: `the ${ENTRY_NOUN[e.kind]} of ${formatMoney(e.amountMinor)}`,
        may: e.kind === 'payment' ? !readOnly : may('customers:write_off'),
      },
    })),
    ...transfers
      .filter((t) => t.status === 'approved')
      .map((t) => ({
        id: t.id,
        on: t.entryDate!,
        undone: t.undone,
        what: t.from.id === id ? `Moved to ${t.to.name}` : `Moved here from ${t.from.name}`,
        sub: `“${t.reason}”`,
        by: t.decidedByName ?? '',
        askedBy: t.askedByName,
        takesOff: t.from.id === id,
        amountMinor: t.amountMinor,
        undo: {
          path: `/credit-transfers/${t.id}`,
          what: `the transfer of ${formatMoney(t.amountMinor)}`,
          may: may('credit:transfer') && !t.party,
        },
      })),
  ].sort((a, b) => b.on.localeCompare(a.on));
  return (
    <Table aria-label="Payments, write-offs and debts moved">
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
        {done.length + waiting.length === 0 ? <Empty span={5}>None yet.</Empty> : null}
        {waiting.map((w) => (
          <TableRow key={w.id} className="tabular-nums text-muted-foreground">
            <TableCell className="whitespace-nowrap">{day(clock.isoDay(w.askedAt))}</TableCell>
            <TableCell>
              {w.what}
              <span className="block text-body-sm">Not counted yet</span>
            </TableCell>
            <TableCell>{w.askedByName}</TableCell>
            <TableCell className="text-right">{formatMoney(w.amountMinor)}</TableCell>
            <TableCell />
          </TableRow>
        ))}
        {done.map((d) => (
          <TableRow key={d.id} className={cn('tabular-nums', undoneClass(d.undone))}>
            <TableCell className="whitespace-nowrap">{day(d.on)}</TableCell>
            <TableCell>
              {d.what}
              <span className="block text-body-sm text-muted-foreground">{d.sub}</span>
            </TableCell>
            <TableCell>
              {d.by}
              {d.askedBy ? (
                <span className="block text-body-sm text-muted-foreground">
                  Asked by {d.askedBy}
                </span>
              ) : null}
            </TableCell>
            <TableCell className="text-right">
              {d.takesOff ? '−' : ''}
              {formatMoney(d.amountMinor)}
            </TableCell>
            <TableCell className="text-right">
              <UndoCell
                undone={d.undone}
                path={d.undo.path}
                what={d.undo.what}
                canManage={d.undo.may}
              />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
