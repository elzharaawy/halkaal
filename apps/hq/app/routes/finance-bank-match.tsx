import { journalSourceLabel, type BankMatch } from '@tably/domain';
import {
  Button,
  Card,
  cn,
  StatTile,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { useState } from 'react';
import { Link, useFetcher } from 'react-router';
import {
  FormError,
  PageHeader,
  TextField,
  fail,
  usePermissions,
  type ActionResult,
} from '../components/bits';
import { MoneyTabs } from '../components/money-bar';
import { apiOrThrow } from '../lib/api.server';
import { send, text } from '../lib/bank.server';
import { financeQuery } from '../lib/finance.server';
import { formatMoney, parseMajor } from '../lib/money';
import { day, money, signedMoney } from '../lib/reports';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/finance-bank-match';

export const meta: Route.MetaFunction = () => [{ title: 'Match statement · Tably HQ' }];
export const handle: PageHandle = { section: 'Finance', title: 'Match statement' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const { businessId } = await financeQuery(request, context);
  const match = await apiOrThrow<BankMatch>(context, `/businesses/${businessId}/bank-match`);
  return { match };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  if (text(form, 'intent') === 'take-back') {
    const id = text(form, 'id');
    if (!/^[0-9a-f-]{36}$/.test(id)) return fail('Something went wrong');
    return send(context, `/bank-statements/${id}`, undefined, 'DELETE');
  }
  const { businessId } = await financeQuery(request, context);
  const balanceMinor = parseMajor(text(form, 'balance'), 'USD', { allowNegative: true });
  if (balanceMinor === null) return fail('Enter the closing balance like 12500.00');
  return send(context, `/businesses/${businessId}/bank-statements`, {
    statementDate: text(form, 'statementDate'),
    balanceMinor,
    lineIds: form.getAll('lineId').map(String),
  });
}

function TakeBack({ id }: { id: string }) {
  const fetcher = useFetcher<typeof action>();
  return (
    <fetcher.Form method="post" className="flex items-center justify-end gap-1">
      <input type="hidden" name="intent" value="take-back" />
      <input type="hidden" name="id" value={id} />
      <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
      <Button type="submit" size="sm" variant="ghost" disabled={fetcher.state !== 'idle'}>
        Match again
      </Button>
    </fetcher.Form>
  );
}

export default function BankMatchPage({ loaderData }: Route.ComponentProps) {
  const { match: m } = loaderData;
  const canManage = usePermissions().includes('finance:manage');
  const fetcher = useFetcher<typeof action>();
  const [date, setDate] = useState(m.today);
  const [balance, setBalance] = useState('');
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  // Only lines up to the statement's day can be on it; a tick on a line that left the list does not count.
  const lines = m.lines.filter((l) => l.entryDate <= date);
  const on = lines.filter((l) => ticked.has(l.id));
  const typed = parseMajor(balance, 'USD', { allowNegative: true });
  const total = m.matchedMinor + on.reduce((s, l) => s + l.amountMinor, 0);
  const left = typed === null ? null : typed - total;
  const allOn = lines.length > 0 && on.length === lines.length;
  return (
    <div className="grid gap-3">
      <PageHeader description="Tick the lines on your bank statement until they add up to its closing balance." />
      <MoneyTabs tab="Match statement" />
      <div className="grid gap-2 md:grid-cols-3">
        <StatTile
          label="Matched so far"
          value={money(m.matchedMinor)}
          detail={
            m.statements[0]
              ? `Statement of ${day(m.statements[0].statementDate)}`
              : 'No statement matched yet'
          }
        />
        <StatTile
          label="In the books"
          value={money(m.bookMinor)}
          detail="1100 Bank checking account"
        />
        <StatTile
          label="Not on a statement yet"
          value={money(m.bookMinor - m.matchedMinor)}
          detail={`${m.lines.length + m.omitted} lines`}
        />
      </div>
      <fetcher.Form method="post" className="grid gap-2">
        {canManage ? (
          <Card className="flex flex-wrap items-end gap-2 p-2">
            <TextField
              id="match-date"
              name="statementDate"
              label="Statement date"
              type="date"
              value={date}
              max={m.today}
              onChange={(e) => setDate(e.target.value)}
              required
            />
            <TextField
              id="match-balance"
              name="balance"
              label="Closing balance"
              inputMode="decimal"
              value={balance}
              placeholder="0.00"
              onChange={(e) => setBalance(e.target.value)}
              required
            />
            <p
              role="status"
              className={cn(
                'flex h-4.5 flex-1 items-center rounded-md px-1.5 text-body',
                left === 0
                  ? 'bg-success-soft text-success'
                  : left === null
                    ? 'bg-muted text-muted-foreground'
                    : 'bg-warning-soft text-warning',
              )}
            >
              {left === 0
                ? 'The statement matches.'
                : left === null
                  ? `Ticked: ${money(total)}`
                  : `${formatMoney(Math.abs(left))} ${left > 0 ? 'still missing' : 'too much'}`}
            </p>
            <Button type="submit" disabled={left !== 0 || fetcher.state !== 'idle'}>
              Save matched statement
            </Button>
            {fetcher.data && !fetcher.data.ok ? (
              <div className="w-full">
                <FormError message={fetcher.data.error} />
              </div>
            ) : null}
          </Card>
        ) : null}
        <Table aria-label="Bank lines">
          <TableHeader>
            <TableRow>
              <TableHead className="w-5">
                <input
                  type="checkbox"
                  aria-label="Tick every line"
                  checked={allOn}
                  disabled={!canManage || lines.length === 0}
                  onChange={() => setTicked(allOn ? new Set() : new Set(lines.map((l) => l.id)))}
                />
              </TableHead>
              <TableHead>Date</TableHead>
              <TableHead>Entry</TableHead>
              <TableHead>Source</TableHead>
              <TableHead>Description</TableHead>
              <TableHead className="text-right">Amount</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {lines.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="text-center text-muted-foreground">
                  Every bank line up to this day is matched.
                </TableCell>
              </TableRow>
            ) : null}
            {lines.map((l) => (
              <TableRow key={l.id} data-state={ticked.has(l.id) ? 'selected' : undefined}>
                <TableCell>
                  <input
                    type="checkbox"
                    name="lineId"
                    value={l.id}
                    aria-label={`${l.description}, ${money(l.amountMinor)}`}
                    checked={ticked.has(l.id)}
                    disabled={!canManage}
                    onChange={(e) => {
                      const next = new Set(ticked);
                      if (e.target.checked) next.add(l.id);
                      else next.delete(l.id);
                      setTicked(next);
                    }}
                  />
                </TableCell>
                <TableCell>{day(l.entryDate)}</TableCell>
                <TableCell>
                  <Link to={`/finance/journal/${l.entryId}`} className="hover:underline">
                    {l.ref}
                  </Link>
                </TableCell>
                <TableCell>{journalSourceLabel(l.sourceType)}</TableCell>
                <TableCell>{l.description}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {signedMoney(l.amountMinor)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {m.omitted > 0 ? (
          <p className="text-body text-muted-foreground">
            The oldest {m.lines.length} lines are shown; {m.omitted} newer ones follow once these
            are matched.
          </p>
        ) : null}
      </fetcher.Form>
      {m.statements.length ? (
        <Table aria-label="Matched statements">
          <TableHeader>
            <TableRow>
              <TableHead>Matched statement</TableHead>
              <TableHead className="text-right">Closing balance</TableHead>
              <TableHead className="text-right">Lines</TableHead>
              <TableHead>By</TableHead>
              <TableHead>
                <span className="sr-only">Match again</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {m.statements.map((s, i) => (
              <TableRow key={s.id}>
                <TableCell>{day(s.statementDate)}</TableCell>
                <TableCell className="text-right tabular-nums">{money(s.balanceMinor)}</TableCell>
                <TableCell className="text-right tabular-nums">{s.lines}</TableCell>
                <TableCell>{s.byName}</TableCell>
                <TableCell>{canManage && i === 0 ? <TakeBack id={s.id} /> : null}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
    </div>
  );
}
