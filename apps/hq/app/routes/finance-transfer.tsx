import {
  ACCOUNT_SECTIONS,
  TRANSFER_TYPES,
  type Transfer,
  type TransferInput,
  type TransferType,
} from '@tably/domain';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { useState } from 'react';
import { redirect, useFetcher, useNavigate } from 'react-router';
import {
  Field,
  FormError,
  PageHeader,
  fail,
  useRecordId,
  type ActionResult,
} from '../components/bits';
import { journalInputClass } from '../components/journal-form';
import { selectClass } from '../components/po-form';
import { useQueryLink } from '../components/sales-report-bar';
import { api } from '../lib/api.server';
import { balance } from '../lib/finance';
import { loadTransfer } from '../lib/finance.server';
import { formatMoney, parseMajor, toMajor } from '../lib/money';
import { day } from '../lib/reports';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/finance-transfer';

export const meta: Route.MetaFunction = () => [{ title: 'Transfer balances · Tably HQ' }];
export const handle: PageHandle = { section: 'Finance', title: 'Transfer balances' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadTransfer(request, context);
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  let payload: { businessId: string; body: TransferInput };
  try {
    payload = JSON.parse(String(form.get('payload'))) as typeof payload;
  } catch {
    return fail('Something went wrong');
  }
  const done = await api<Transfer>(context, `/businesses/${payload.businessId}/transfers`, {
    method: 'POST',
    body: payload.body,
  });
  if (!done.ok) return fail(done.error?.message ?? 'Something went wrong');
  throw redirect(`/finance/journal/${done.data.entryId}`);
}

const typeLabel = (t: TransferType) => ACCOUNT_SECTIONS.find((s) => s.type === t)!.label;

export default function TransferPage({ loaderData }: Route.ComponentProps) {
  const { balances: b, choices } = loaderData;
  const fetcher = useFetcher<typeof action>();
  const id = useRecordId(fetcher.data);
  const link = useQueryLink();
  const navigate = useNavigate();
  const [type, setType] = useState<TransferType>('asset');
  /** What was typed for each account chosen; null = its whole balance. */
  const [chosen, setChosen] = useState<Record<string, string | null>>({});
  const [toId, setToId] = useState('');
  const [reason, setReason] = useState('');

  const accounts = b.accounts.filter((a) => a.type === type);
  const to = accounts.find((a) => a.id === toId) ?? null;
  const from = accounts
    .filter((a) => a.id in chosen && a.id !== toId && a.balanceMinor !== 0)
    .map((a) => {
      const typed = chosen[a.id] ?? null;
      const amountMinor = typed === null ? Math.abs(a.balanceMinor) : parseMajor(typed);
      const problem =
        amountMinor === null || amountMinor <= 0
          ? 'Type an amount'
          : amountMinor > Math.abs(a.balanceMinor)
            ? 'More than it holds'
            : null;
      const moved = problem ? 0 : Math.sign(a.balanceMinor) * amountMinor!;
      return { ...a, amountMinor: amountMinor ?? 0, problem, moved };
    });
  const moved = from.reduce((n, a) => n + a.moved, 0);
  /** Dated before today: accounts that would now end on the other side of zero. */
  const below = from
    .map((a) => ({ name: a.name, was: a.todayMinor, is: a.todayMinor - a.moved }))
    .filter((a) => a.was >= 0 && a.is < 0);
  const locked = b.lockedThrough !== null && b.asOf <= b.lockedThrough;
  const cancelOut = from.length > 0 && moved === 0 && from.every((a) => !a.problem);
  const busy = fetcher.state !== 'idle';
  const ready =
    !busy &&
    !locked &&
    to !== null &&
    from.length > 0 &&
    moved !== 0 &&
    reason.trim() !== '' &&
    from.every((a) => !a.problem);
  const send = () =>
    void fetcher.submit(
      {
        payload: JSON.stringify({
          businessId: b.businessId,
          body: {
            id,
            entryDate: b.asOf,
            locationId: b.locationId,
            from: from.map((a) => ({
              accountId: a.id,
              balanceMinor: a.balanceMinor,
              amountMinor: a.amountMinor,
            })),
            to: { accountId: to!.id, balanceMinor: to!.balanceMinor },
            reason: reason.trim(),
          } satisfies TransferInput,
        }),
      },
      { method: 'post' },
    );
  const pick = (a: string, on: boolean) => {
    const next = { ...chosen };
    if (on) next[a] = null;
    else delete next[a];
    setChosen(next);
  };

  return (
    <div className="grid gap-3">
      <PageHeader description="Move what one or more accounts hold to another account of the same type. Card money, takings, tips, stock, bills, taxes and the drawer have their own pages." />
      <div className="grid items-start gap-3 lg:grid-cols-[1fr_440px]">
        <div className="grid gap-3">
          <Card>
            <CardContent className="grid gap-2 pt-2 md:grid-cols-3">
              <Field label="Kind" htmlFor="transfer-type">
                <select
                  id="transfer-type"
                  className={selectClass}
                  value={type}
                  onChange={(e) => {
                    setType(e.target.value as TransferType);
                    setChosen({});
                    setToId('');
                  }}
                >
                  {TRANSFER_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {typeLabel(t)}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Day" htmlFor="transfer-day">
                <input
                  id="transfer-day"
                  type="date"
                  className={journalInputClass}
                  key={b.asOf}
                  defaultValue={b.asOf}
                  max={b.today}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v && v <= b.today)
                      void navigate(link({ asOf: v === b.today ? null : v }), { replace: true });
                  }}
                />
              </Field>
              <Field label="For" htmlFor="transfer-location">
                <select
                  id="transfer-location"
                  className={selectClass}
                  value={b.locationId ?? 'all'}
                  onChange={(e) =>
                    void navigate(
                      link({ location: e.target.value === 'all' ? null : e.target.value }),
                      { replace: true },
                    )
                  }
                >
                  <option value="all">The whole business</option>
                  {choices.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name} only
                    </option>
                  ))}
                </select>
              </Field>
            </CardContent>
          </Card>
          <Card role="region" aria-label="From" className="overflow-hidden">
            <CardHeader className="border-b">
              <CardTitle>From</CardTitle>
              <p className="text-body-sm text-muted-foreground">
                The whole balance, or a part of it.
              </p>
            </CardHeader>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Account</TableHead>
                  <TableHead className="text-right">Balance on {day(b.asOf)}</TableHead>
                  <TableHead className="w-[160px] text-right">Move</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {accounts.map((a) => {
                  const row = from.find((f) => f.id === a.id);
                  return (
                    <TableRow key={a.id}>
                      <TableCell>
                        <label className="flex items-center gap-1">
                          <input
                            type="checkbox"
                            className="size-2 accent-primary"
                            checked={row !== undefined}
                            disabled={a.balanceMinor === 0 || a.id === toId}
                            onChange={(e) => pick(a.id, e.target.checked)}
                          />
                          <span className="tabular-nums text-muted-foreground">{a.code}</span>
                          {a.name}
                        </label>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {balance(a.balanceMinor)}
                      </TableCell>
                      <TableCell className="text-right">
                        {row ? (
                          <>
                            <Input
                              aria-label={`Move from ${a.name}`}
                              inputMode="decimal"
                              className="text-right tabular-nums"
                              aria-invalid={row.problem !== null}
                              value={chosen[a.id] ?? toMajor(Math.abs(a.balanceMinor))}
                              onChange={(e) => setChosen({ ...chosen, [a.id]: e.target.value })}
                            />
                            {row.problem ? (
                              <span className="text-body-sm text-danger">{row.problem}</span>
                            ) : null}
                          </>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </Card>
          <Card>
            <CardContent className="grid gap-2 pt-2 md:grid-cols-2">
              <Field label="To" htmlFor="transfer-to">
                <select
                  id="transfer-to"
                  className={selectClass}
                  value={toId}
                  onChange={(e) => {
                    setToId(e.target.value);
                    pick(e.target.value, false);
                  }}
                >
                  <option value="">Choose an account</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} {a.name} · {balance(a.balanceMinor)}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Why" htmlFor="transfer-reason">
                <Input
                  id="transfer-reason"
                  value={reason}
                  maxLength={200}
                  autoComplete="off"
                  onChange={(e) => setReason(e.target.value)}
                />
              </Field>
            </CardContent>
          </Card>
        </div>
        <Card role="region" aria-label="What will post" className="overflow-hidden">
          <CardHeader className="border-b">
            <CardTitle>What will post</CardTitle>
            <p className="text-body-sm text-muted-foreground">One entry of {day(b.asOf)}.</p>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Account</TableHead>
                <TableHead className="text-right">Before</TableHead>
                <TableHead className="text-right">After</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {from.map((a) => (
                <TableRow key={a.id}>
                  <TableCell>
                    {a.code} {a.name}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {balance(a.balanceMinor)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {balance(a.balanceMinor - a.moved)}
                  </TableCell>
                </TableRow>
              ))}
              {to ? (
                <TableRow className="font-semibold">
                  <TableCell>
                    {to.code} {to.name}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {balance(to.balanceMinor)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {balance(to.balanceMinor + moved)}
                  </TableCell>
                </TableRow>
              ) : null}
              {from.length === 0 && !to ? (
                <TableRow>
                  <TableCell colSpan={3} className="py-3 text-center text-muted-foreground">
                    Choose what to move and where to.
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
          <CardContent className="grid justify-items-start gap-1.5 pt-2">
            {locked ? (
              <FormError
                message={`The books are locked up to ${day(b.lockedThrough!)}. Choose a later day.`}
              />
            ) : null}
            {cancelOut ? (
              <p className="text-body text-warning">
                These accounts cancel out: nothing would move.
              </p>
            ) : null}
            {below.map((a) => (
              <p key={a.name} className="text-body text-warning">
                {a.name} holds less today: it would end below zero now ({balance(a.is)}).
              </p>
            ))}
            {fetcher.data && !fetcher.data.ok ? <FormError message={fetcher.data.error} /> : null}
            <p className="text-body text-muted-foreground">
              Profit does not change. It can be changed or deleted from the journal later.
            </p>
            <Button disabled={!ready} onClick={send}>
              {moved ? `Transfer ${formatMoney(Math.abs(moved))}` : 'Transfer'}
            </Button>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
