import {
  ASSET_KIND_LABEL,
  ASSET_KINDS,
  assetInputSchema,
  assetPreview,
  MAX_ASSET_MONTHS,
  toSpread,
  type AssetHow,
  type AssetKind,
  type AssetLine,
  type MaybeBooked,
  type NamedAccount,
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
import { Form, Link, redirect, useFetcher, useSearchParams } from 'react-router';
import { Field, FormError, TextField, useRecordId, type ActionResult } from '../components/bits';
import { ChoiceCard } from '../components/choice-card';
import { selectClass } from '../components/po-form';
import { api } from '../lib/api.server';
import { loadAssetForm } from '../lib/assets.server';
import { parseMajor, toMajor } from '../lib/money';
import { day, money } from '../lib/reports';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/fixed-asset-new';

export const meta: Route.MetaFunction = () => [{ title: 'Add an asset · Tably HQ' }];
export const handle: PageHandle = { section: 'Finance · Fixed assets', title: 'Add an asset' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadAssetForm(request, context);
}

type Answer = ActionResult & { maybe?: MaybeBooked };

export async function action({ request, context }: Route.ActionArgs): Promise<Answer> {
  const form = await request.formData();
  let sent: unknown;
  try {
    sent = JSON.parse(String(form.get('payload')));
  } catch {
    return { ok: false, error: 'Something went wrong' };
  }
  const read = assetInputSchema.safeParse(sent);
  if (!read.success)
    return { ok: false, error: read.error.issues[0]?.message ?? 'Something is missing' };
  const r = await api<{ id: string }>(
    context,
    `/businesses/${encodeURIComponent(String(form.get('businessId')))}/fixed-assets`,
    { method: 'POST', body: read.data },
  );
  if (r.ok) throw redirect(`/finance/assets/${r.data.id}`);
  return {
    ok: false,
    error: r.error?.message ?? 'Something went wrong',
    code: r.error?.code,
    ...(r.error?.code === 'MAYBE_BOOKED' ? { maybe: r.error.details as MaybeBooked } : {}),
  };
}

const named = (a: NamedAccount | null, code: string) => (a ? `${a.code} ${a.name}` : code);
const lineText = (l: AssetLine) =>
  `${day(l.day)} · ${l.description} · ${named(l.account, '')} · ${money(l.leftMinor)}`;

/** The books have the same amount near that day: is it this one? */
function MaybeCard({
  maybe,
  onThis,
  onOther,
  busy,
}: {
  maybe: MaybeBooked;
  onThis: (line: AssetLine) => void;
  onOther: () => void;
  busy: boolean;
}) {
  return (
    <Card role="alert" aria-label="Is it this one?" className="border-warning bg-warning-soft">
      <CardHeader>
        <CardTitle>Is it this one?</CardTitle>
        <p className="text-body">
          The books have the same amount near that day. Nothing has been posted yet.
        </p>
      </CardHeader>
      <CardContent className="grid gap-1">
        {maybe.lines.map((l) => (
          <div key={l.lineId} className="flex flex-wrap items-center justify-between gap-1">
            <span>{lineText(l)}</span>
            <Button type="button" size="sm" variant="outline" onClick={() => onThis(l)}>
              Yes, use this one
            </Button>
          </div>
        ))}
        {maybe.assets.map((a) => (
          <p key={a.id}>
            In the register already:{' '}
            <Link to={`/finance/assets/${a.id}`} className="text-primary underline">
              {a.name}
            </Link>
            , {day(a.day)}
          </p>
        ))}
        <div className="flex justify-end pt-1">
          <Button type="button" variant="outline" disabled={busy} onClick={onOther}>
            No, it is another one: add it
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

export default function NewAssetPage({ loaderData }: Route.ComponentProps) {
  const { register: r, businessId, anchorId, start, search } = loaderData;
  const [params] = useSearchParams();
  const fetcher = useFetcher<typeof action>();
  const id = useRecordId(fetcher.data);
  const busy = fetcher.state !== 'idle';
  const started = loaderData.equipment.find((l) => l.lineId === start.lineId) ?? null;

  const [how, setHow] = useState<AssetHow | null>(started ? 'booked' : null);
  const [line, setLine] = useState<AssetLine | null>(started);
  const [name, setName] = useState(start.name);
  const [kind, setKind] = useState<AssetKind>('equipment');
  const [note, setNote] = useState('');
  const [end, setEnd] = useState('');
  const [before, setBefore] = useState('');
  const [months, setMonths] = useState('60');
  // Null until somebody types over what the line or the day says.
  const [placeId, setPlaceId] = useState<string | null>(null);
  const [cost, setCost] = useState<string | null>(started ? start.cost : null);
  const [on, setOn] = useState<string | null>(null);
  const [first, setFirst] = useState<string | null>(null);
  const [answered, setAnswered] = useState<unknown>(null);

  const fromLine = how === 'booked' || how === 'expense';
  const chosen = fromLine ? line : null;
  const lines = how === 'booked' ? loaderData.equipment : loaderData.expense;
  const options =
    chosen && !lines.some((l) => l.lineId === chosen.lineId) ? [chosen, ...lines] : lines;
  const place =
    r.places.find((p) => p.id === (placeId ?? chosen?.locationId ?? anchorId)) ?? r.places[0];
  const today = place?.today ?? r.today;
  const entryDay = how === 'booked' ? (chosen?.day ?? today) : (on ?? chosen?.day ?? today);
  const firstMonth = first ?? entryDay.slice(0, 7);
  const costText = cost ?? (chosen ? toMajor(chosen.leftMinor) : '');
  const used = months.trim() === '' ? 0 : Number(months);

  const plan = {
    costMinor: parseMajor(costText) ?? 0,
    endValueMinor: used === 0 ? 0 : (parseMajor(end || '0') ?? -1),
    lostBeforeMinor: how === 'owned' ? (parseMajor(before || '0') ?? -1) : 0,
    months: used,
    firstMonth,
  };
  const problem = !how
    ? null
    : fromLine && !chosen
      ? 'Choose where it is in the books'
      : plan.costMinor <= 0
        ? 'Type what it cost, like 4,000.00'
        : chosen && plan.costMinor > chosen.leftMinor
          ? `Only ${money(chosen.leftMinor)} of it is left`
          : plan.endValueMinor < 0
            ? 'The value at the end is an amount like 500.00'
            : plan.lostBeforeMinor < 0 || plan.lostBeforeMinor > plan.costMinor
              ? 'What it has lost already is at most what it cost'
              : !Number.isInteger(used) || used < 0 || used > MAX_ASSET_MONTHS
                ? `Months: a whole number up to ${MAX_ASSET_MONTHS}`
                : used > 0 && toSpread(plan) <= 0
                  ? 'Nothing is left to spread over the months'
                  : entryDay > today
                    ? 'That day has not come yet'
                    : !/^\d{4}-(0[1-9]|1[0-2])$/.test(firstMonth) ||
                        firstMonth < entryDay.slice(0, 7)
                      ? 'The first month cannot be before it is on the books'
                      : null;
  const preview =
    how && !problem
      ? assetPreview(
          { ...plan, how, day: entryDay, today },
          {
            cost: named(r.accounts.cost, ''),
            lost: named(r.accounts.lost, ''),
            expense: named(r.accounts.expense, ''),
            bank: named(r.bank, '1100'),
            equity: named(r.equity, '3900'),
            from: chosen ? named(chosen.account, '') : '',
          },
        )
      : null;

  const submit = (notBooked: boolean) =>
    void fetcher.submit(
      {
        businessId,
        payload: JSON.stringify({
          id,
          locationId: place?.id,
          name: name.trim(),
          kind,
          note: note.trim(),
          how,
          lineId: chosen?.lineId ?? null,
          entryDate: how === 'booked' ? null : entryDay,
          ...plan,
          notBooked,
        }),
      },
      { method: 'post' },
    );
  const choose = (next: AssetHow) => {
    if (next === how) return;
    setHow(next);
    setLine(null);
    setCost(null);
    setOn(null);
    setFirst(null);
  };
  const take = (l: AssetLine) => {
    setHow(l.account.id === r.accounts.cost.id ? 'booked' : 'expense');
    setLine(l);
    setCost(null);
    setOn(null);
    setFirst(null);
    setAnswered(fetcher.data);
  };
  const answer =
    fetcher.data && !fetcher.data.ok && fetcher.data !== answered ? fetcher.data : null;
  const { cost: account } = r.accounts;

  return (
    <div className="grid max-w-[1000px] gap-3">
      <Card>
        <CardHeader>
          <CardTitle>How is it in the books today?</CardTitle>
          <p className="text-body-sm text-muted-foreground">So that it is never booked twice.</p>
        </CardHeader>
        <CardContent className="grid gap-2">
          <fieldset className="grid gap-1">
            <legend className="sr-only">How is it in the books today?</legend>
            {(
              [
                [
                  'booked',
                  `It is on account ${account.code} already`,
                  'From a supplier bill, or typed by hand. Nothing is posted.',
                ],
                [
                  'expense',
                  'It was entered as an expense',
                  `It moves from that expense to ${account.code}. No money moves.`,
                ],
                [
                  'bank',
                  'Not at all: it was paid from the bank',
                  `Posts the purchase: ${account.code} against ${named(r.bank, '1100')}.`,
                ],
                [
                  'owned',
                  'Not at all: we owned it before Tably',
                  `Posts what it is worth now, against ${named(r.equity, '3900')}.`,
                ],
              ] as const
            ).map(([value, title, says]) => (
              <ChoiceCard
                key={value}
                name="how"
                value={value}
                checked={how === value}
                onChoose={() => choose(value)}
                title={title}
              >
                {says}
              </ChoiceCard>
            ))}
          </fieldset>
          {how === 'expense' ? (
            <Form method="get" replace className="flex flex-wrap items-end gap-1" role="search">
              {[...params].map(([k, v]) =>
                k === 'q' ? null : <input key={k} type="hidden" name={k} value={v} />,
              )}
              <Field label="Find it" htmlFor="asset-search">
                <Input
                  id="asset-search"
                  name="q"
                  defaultValue={search}
                  placeholder="Supplier, note or amount"
                  className="w-[320px]"
                />
              </Field>
              <Button type="submit" variant="outline">
                Search
              </Button>
            </Form>
          ) : null}
          {fromLine ? (
            <Field
              label={how === 'booked' ? 'Which one?' : 'Which expense?'}
              htmlFor="asset-line"
              hint={
                chosen
                  ? `Supplier bills${how === 'expense' ? ', expenses' : ''} and entries typed by hand. ${money(chosen.leftMinor)} of it is left to take.`
                  : options.length === 0
                    ? `Nothing ${search && how === 'expense' ? `found for “${search}”` : 'is waiting there'}.`
                    : `Supplier bills${how === 'expense' ? ', expenses' : ''} and entries typed by hand, newest first.`
              }
            >
              <select
                id="asset-line"
                className={selectClass}
                value={chosen?.lineId ?? ''}
                onChange={(e) => {
                  setLine(options.find((l) => l.lineId === e.target.value) ?? null);
                  setCost(null);
                  setOn(null);
                  setFirst(null);
                }}
              >
                <option value="">Choose…</option>
                {options.map((l) => (
                  <option key={l.lineId} value={l.lineId}>
                    {lineText(l)}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
          <p className="text-body text-muted-foreground">
            <Link to="/purchasing/bills/new" className="text-primary hover:underline">
              It was bought on a supplier bill that is not entered yet?
            </Link>{' '}
            Enter the bill first, with a line on {named(account, '')}.
          </p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>The asset</CardTitle>
        </CardHeader>
        <CardContent className="grid items-start gap-2 md:grid-cols-3">
          <TextField
            id="asset-name"
            label="Name"
            value={name}
            maxLength={80}
            autoComplete="off"
            onChange={(e) => setName(e.target.value)}
          />
          <Field label="Kind" htmlFor="asset-kind">
            <select
              id="asset-kind"
              className={selectClass}
              value={kind}
              onChange={(e) => setKind(e.target.value as AssetKind)}
            >
              {ASSET_KINDS.map((k) => (
                <option key={k} value={k}>
                  {ASSET_KIND_LABEL[k]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Venue" htmlFor="asset-place">
            <select
              id="asset-place"
              className={selectClass}
              value={place?.id ?? ''}
              onChange={(e) => setPlaceId(e.target.value)}
            >
              {r.places.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
          <TextField
            id="asset-cost"
            label="Cost"
            inputMode="decimal"
            placeholder="4,000.00"
            value={costText}
            hint={how === 'owned' ? 'What it cost when it was new' : undefined}
            onChange={(e) => setCost(e.target.value)}
          />
          {how === 'owned' ? (
            <TextField
              id="asset-before"
              label="Lost in value already"
              inputMode="decimal"
              placeholder="0.00"
              value={before}
              hint="Since it was new"
              onChange={(e) => setBefore(e.target.value)}
            />
          ) : null}
          <TextField
            id="asset-end"
            label="Value at the end"
            inputMode="decimal"
            placeholder="0.00"
            value={used === 0 ? '' : end}
            disabled={used === 0}
            hint="What it is still worth after those months"
            onChange={(e) => setEnd(e.target.value)}
          />
          <TextField
            id="asset-months"
            label={how === 'owned' ? 'Months still to come' : 'Months it is used'}
            inputMode="numeric"
            value={months}
            hint="Leave empty if it keeps its value"
            onChange={(e) => setMonths(e.target.value)}
          />
          <TextField
            id="asset-day"
            type="date"
            label={
              how === 'expense'
                ? 'Day it moves in the books'
                : how === 'booked'
                  ? 'On the books since'
                  : 'Day'
            }
            value={entryDay}
            max={today}
            readOnly={how === 'booked'}
            hint={r.lockedThrough ? `Books are locked to ${day(r.lockedThrough)}` : undefined}
            onChange={(e) => setOn(e.target.value || null)}
          />
          <TextField
            id="asset-first"
            type="month"
            label="First month"
            value={firstMonth}
            min={entryDay.slice(0, 7)}
            disabled={used === 0}
            hint="Counts in full"
            onChange={(e) => setFirst(e.target.value || null)}
          />
          <TextField
            id="asset-note"
            label="Note"
            maxLength={200}
            placeholder="Serial number"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </CardContent>
      </Card>
      <Card role="region" aria-label="What this posts" className="overflow-hidden">
        <CardHeader className="border-b">
          <CardTitle>What this posts</CardTitle>
          {how === 'booked' ? (
            <p className="text-body-sm text-muted-foreground">
              The purchase is in the books already: only its months are posted.
            </p>
          ) : null}
        </CardHeader>
        {preview ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Day</TableHead>
                <TableHead>What</TableHead>
                <TableHead>Debit</TableHead>
                <TableHead>Credit</TableHead>
                <TableHead className="text-right">Amount</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {preview.lines.map((l, i) => (
                <TableRow key={i}>
                  <TableCell className="whitespace-nowrap">{day(l.day)}</TableCell>
                  <TableCell>{l.what}</TableCell>
                  <TableCell>{l.debit}</TableCell>
                  <TableCell>{l.credit}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(l.amountMinor)}</TableCell>
                </TableRow>
              ))}
              <TableRow className="text-muted-foreground">
                <TableCell colSpan={5}>
                  {preview.then ??
                    (used === 0 ? 'It keeps its value: no months.' : 'Then nothing any more.')}
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        ) : (
          <CardContent className="pt-2 text-muted-foreground">
            {how ? problem : 'Say first how it is in the books today.'}
          </CardContent>
        )}
      </Card>
      {answer?.maybe ? (
        <MaybeCard maybe={answer.maybe} busy={busy} onThis={take} onOther={() => submit(true)} />
      ) : (
        <FormError message={answer?.error} />
      )}
      <div className="flex justify-end gap-1">
        <Button asChild variant="outline">
          <Link to="/finance/assets">Cancel</Link>
        </Button>
        <Button
          type="button"
          disabled={busy || !preview || !name.trim() || !!answer?.maybe}
          onClick={() => submit(false)}
        >
          Add the asset
        </Button>
      </div>
    </div>
  );
}
