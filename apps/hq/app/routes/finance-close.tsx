import {
  addMonths,
  FISCAL_MONTHS,
  monthLabel,
  quickBooksFiles,
  type MonthEnd,
} from '@tably/domain';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Modal,
  ModalContent,
  ModalTrigger,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { AlertTriangle, Check, Lock } from 'lucide-react';
import { Link, useFetcher } from 'react-router';
import {
  FormError,
  PageHeader,
  TextField,
  fail,
  useDialogState,
  usePermissions,
  type ActionResult,
} from '../components/bits';
import { ExportMenu } from '../components/export-menu';
import { DialogButtons, MoneyTabs } from '../components/money-bar';
import { QuerySelect } from '../components/sales-report-bar';
import { useClock } from '../components/location-clock';
import { send, text } from '../lib/bank.server';
import { financeQuery, loadJournalExport, loadMonthEnd } from '../lib/finance.server';
import { day, money } from '../lib/reports';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/finance-close';

export const meta: Route.MetaFunction = () => [{ title: 'Month end · Tably HQ' }];
export const handle: PageHandle = {
  section: 'Finance',
  title: 'Month end',
  titleFrom: (d) => {
    const m = (d as { report?: MonthEnd } | undefined)?.report;
    return m ? `Month end: ${monthLabel(m.month)}` : null;
  },
};

export async function loader({ request, context }: Route.LoaderArgs) {
  const { report, today } = await loadMonthEnd(request, context);
  // How many files QuickBooks needs for the month (1 000 rows each).
  const lines = await loadJournalExport(request, context);
  return { report, today, parts: quickBooksFiles(lines.report.lines).length };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  if (text(form, 'intent') === 'unlock') {
    const id = text(form, 'id');
    if (!/^[0-9a-f-]{36}$/.test(id)) return fail('Something went wrong');
    return send(context, `/period-locks/${id}/unlock`, { reason: text(form, 'reason') });
  }
  const { businessId } = await financeQuery(request, context);
  return send(context, `/businesses/${businessId}/period-locks`, { month: text(form, 'month') });
}

function LockDialog({ m, name }: { m: MonthEnd; name: string }) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const warnings = m.checks.filter((c) => !c.ok);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button disabled={!m.over}>
          <Lock aria-hidden /> Lock {name}
        </Button>
      </ModalTrigger>
      <ModalContent
        title={`Lock ${monthLabel(m.month)}`}
        description={`Nothing posts on or before ${day(m.to)} any more, in this month or an earlier one.`}
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="lock" />
          <input type="hidden" name="month" value={m.month} />
          {warnings.length ? (
            <div className="grid gap-1 rounded-md bg-warning-soft px-1.5 py-1 text-body">
              <p className="font-medium">Still open, and kept with the lock:</p>
              <ul className="list-disc pl-2.5">
                {warnings.map((w) => (
                  <li key={w.key}>{w.text}</li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="text-body">Everything on the list is done.</p>
          )}
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <DialogButtons busy={fetcher.state !== 'idle'}>Lock {name}</DialogButtons>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

function UnlockDialog({ id, name }: { id: string; name: string }) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline">Unlock {name}</Button>
      </ModalTrigger>
      <ModalContent
        title={`Unlock ${name}`}
        description="Entries can be dated in it again. If you already sent the month to your accountant, tell them. Your name and the reason stay on record."
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="unlock" />
          <input type="hidden" name="id" value={id} />
          <TextField id="unlock-reason" name="reason" label="Reason" maxLength={200} required />
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <DialogButtons busy={fetcher.state !== 'idle'}>Unlock {name}</DialogButtons>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

/** "Jan–Dec 2026", or "Apr 2026 – Mar 2027". */
function fiscalYear(month: string, start: number): string {
  const y = Number(month.slice(0, 4));
  const first = Number(month.slice(5, 7)) >= start ? y : y - 1;
  return start === 1
    ? `Jan–Dec ${first}`
    : `${FISCAL_MONTHS[start - 1]} ${first} – ${FISCAL_MONTHS[start - 2]} ${first + 1}`;
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}

export default function MonthEndPage({ loaderData }: Route.ComponentProps) {
  const clock = useClock();
  const { report: m, today, parts } = loaderData;
  const canClose = usePermissions().includes('finance:close');
  const name = monthLabel(m.month).split(' ')[0]!;
  const now = today.slice(0, 7);
  const months = Array.from({ length: 24 }, (_, i) => addMonths(now, -i));
  if (!months.includes(m.month)) months.push(m.month);
  const done = m.checks.filter((c) => c.ok).length;
  const query = `month=${m.month}`;
  return (
    <div className="grid gap-3">
      <PageHeader
        actions={
          <>
            <QuerySelect
              id="close-month"
              name="month"
              label="Month"
              value={m.month}
              options={months.map((x) => ({ value: x, label: monthLabel(x) }))}
            />
            {Array.from({ length: parts }, (_, i) => (
              <Button key={i} asChild variant="outline">
                <a href={`/finance/export/quickbooks?${query}&part=${i + 1}`} download>
                  Export for QuickBooks Online{parts > 1 ? ` (${i + 1} of ${parts})` : ''}
                </a>
              </Button>
            ))}
            <ExportMenu path="/finance/export/month-journal" query={query} report={null} />
            {!canClose ? null : m.lock && m.canUnlock ? (
              <UnlockDialog id={m.lock.id} name={name} />
            ) : m.locked ? null : (
              <LockDialog m={m} name={name} />
            )}
          </>
        }
      />
      <MoneyTabs tab="Month end" />
      <div className="grid items-start gap-2 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="grid gap-2">
          <Card>
            <CardHeader className="flex-row items-center justify-between border-b">
              <CardTitle>{m.locked ? 'Locked' : 'Before you lock'}</CardTitle>
              {m.locked ? (
                <StatusPill tone="success">Locked up to {day(m.lockedThrough ?? m.to)}</StatusPill>
              ) : (
                <span className="text-body-sm text-muted-foreground">
                  {done} of {m.checks.length} done
                </span>
              )}
            </CardHeader>
            <CardContent className="grid gap-1.5 pt-2">
              <ul className="grid gap-1.5" aria-label="Checklist">
                {m.checks.map((c) => (
                  <li key={c.key} className="flex items-start gap-1 text-body-lg">
                    {c.ok ? (
                      <Check aria-label="Done" className="mt-0.5 size-2.5 shrink-0 text-success" />
                    ) : (
                      <AlertTriangle
                        aria-label="Still open"
                        className="mt-0.5 size-2.5 shrink-0 text-warning"
                      />
                    )}
                    {c.text}
                  </li>
                ))}
              </ul>
              <p className="text-body-sm text-muted-foreground">
                {m.locked || m.over
                  ? 'Warnings do not stop the lock; they are kept with it.'
                  : `${name} can be locked once its last trading day is over at every location.`}
              </p>
            </CardContent>
          </Card>
          <Card className="overflow-hidden">
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle>Posted after close</CardTitle>
              <span className="text-body-sm text-muted-foreground">
                late offline sales, posted on the next open day
              </span>
            </CardHeader>
            <Table aria-label="Posted after close">
              <TableHeader>
                <TableRow>
                  <TableHead>Entry</TableHead>
                  <TableHead>Belongs to</TableHead>
                  <TableHead>Posted on</TableHead>
                  <TableHead className="text-right">Net</TableHead>
                  <TableHead>
                    <span className="sr-only">Open</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {m.late.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center text-muted-foreground">
                      Nothing arrived late.
                    </TableCell>
                  </TableRow>
                ) : null}
                {m.late.map((e) => (
                  <TableRow key={e.entryId}>
                    <TableCell>
                      {e.description}
                      {e.locationName ? ` · ${e.locationName}` : ''}
                    </TableCell>
                    <TableCell>{day(e.belongsTo)}</TableCell>
                    <TableCell>{day(e.postedOn)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {money(e.amountMinor)}
                    </TableCell>
                    <TableCell className="text-right">
                      <Link
                        to={`/finance/journal/${e.entryId}`}
                        className="text-primary hover:underline"
                      >
                        Open {e.ref}
                      </Link>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        </div>
        <Card>
          <CardHeader>
            <CardTitle>{name} in short</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2">
            <dl className="grid gap-1.5 text-body-lg">
              <Fact label="Net sales" value={money(m.netSalesMinor)} />
              <Fact label="Gross profit" value={money(m.grossProfitMinor)} />
              <Fact label="Net profit" value={money(m.netProfitMinor)} />
              <Fact label="Entries" value={m.entries.toLocaleString('en-US')} />
              <Fact label="Fiscal year" value={fiscalYear(m.month, m.fiscalYearStartMonth)} />
            </dl>
            {m.history.length ? (
              <ul className="grid gap-1 border-t pt-1.5 text-body" aria-label="Locks">
                {m.history.map((h) => (
                  <li key={h.id}>
                    Locked by {h.lockedByName}, {clock.date(h.lockedAt)}
                    {h.warnings.length ? `, with ${h.warnings.length} still open` : ''}
                    {h.unlocked
                      ? `. Unlocked by ${h.unlocked.byName}, ${clock.date(h.unlocked.at)}: ${h.unlocked.reason}`
                      : ''}
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="border-t pt-1.5 text-body-sm text-muted-foreground">
              Locking stops anything posting on or before {day(m.to)}. A sale that arrives late from
              a Relay posts on the first open day, linked to its sale, and appears here. Unlocking
              needs the Finance close permission and is recorded.
            </p>
            <p className="text-body-sm text-muted-foreground">
              The QuickBooks file has one journal per day and location. Before importing, create
              accounts with the same names in QuickBooks, add a vendor called &quot;Tably
              suppliers&quot; (for accounts payable), and turn account numbers off.
            </p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
