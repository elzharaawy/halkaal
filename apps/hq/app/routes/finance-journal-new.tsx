import { MANUAL_ENTRY_APPROVAL_MINOR, needsSecondApprover, type ManualEntry } from '@tably/domain';
import {
  Button,
  Card,
  cn,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { AlertTriangle, Check, Plus, X } from 'lucide-react';
import { useState } from 'react';
import { redirect, useFetcher } from 'react-router';
import { Field, FormError, PageHeader, fail, type ActionResult } from '../components/bits';
import { selectClass } from '../components/po-form';
import { api, apiOrThrow } from '../lib/api.server';
import { financeQuery, loadChart } from '../lib/finance.server';
import { formatMoney, parseMajor } from '../lib/money';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/finance-journal-new';

export const meta: Route.MetaFunction = () => [{ title: 'New journal · Tably HQ' }];
export const handle: PageHandle = {
  section: 'Finance · Journal',
  title: 'New journal',
  titleFrom: (d) =>
    (d as { draft?: ManualEntry | null } | undefined)?.draft ? 'Edit draft journal' : null,
};

export async function loader({ request, context }: Route.LoaderArgs) {
  const f = await financeQuery(request, context);
  const chart = await loadChart(context, f.businessId);
  const draftId = f.query.get('draft');
  const draft = draftId
    ? await apiOrThrow<ManualEntry>(context, `/manual-entries/${draftId}`)
    : null;
  if (draft && (draft.status !== 'draft' || !draft.canEdit))
    throw redirect(`/finance/manual/${draft.id}`);
  return {
    businessId: f.businessId,
    today: f.today,
    // Manual lines never touch system accounts (decision 5) or archived ones.
    accounts: chart.accounts
      .filter((a) => a.isActive && !a.isSystem)
      .map((a) => ({ id: a.id, label: `${a.code} ${a.name}` })),
    locations: f.choices,
    draft,
  };
}

interface Payload {
  businessId: string;
  draftId: string | null;
  body: Record<string, unknown>;
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  let payload: Payload;
  try {
    payload = JSON.parse(String(form.get('payload'))) as Payload;
  } catch {
    return fail('Something went wrong');
  }
  const result = payload.draftId
    ? await api<ManualEntry>(context, `/manual-entries/${payload.draftId}`, {
        method: 'PUT',
        body: payload.body,
      })
    : await api<ManualEntry>(context, `/businesses/${payload.businessId}/manual-entries`, {
        method: 'POST',
        body: payload.body,
      });
  if (!result.ok) return fail(result.error?.message ?? 'Something went wrong');
  const saved = result.data;
  throw redirect(
    saved.status === 'posted' && saved.entry
      ? `/finance/journal/${saved.entry.id}`
      : `/finance/manual/${saved.id}`,
  );
}

interface Line {
  key: number;
  accountId: string;
  debit: string;
  credit: string;
  memo: string;
}

const inputClass =
  'h-4.5 w-full rounded-md border border-border bg-surface px-1.5 text-body outline-none focus-visible:ring-2 focus-visible:ring-primary';

let nextKey = 1;
const blank = (): Line => ({ key: nextKey++, accountId: '', debit: '', credit: '', memo: '' });

const cents = (v: string) => (v.trim() === '' ? 0 : parseMajor(v));

export default function NewJournalPage({ loaderData }: Route.ComponentProps) {
  const { businessId, today, accounts, locations, draft } = loaderData;
  const fetcher = useFetcher<typeof action>();
  const [entryDate, setEntryDate] = useState(draft?.entryDate ?? today);
  const [description, setDescription] = useState(draft?.description ?? '');
  const [note, setNote] = useState(draft?.note ?? '');
  const [locationId, setLocationId] = useState(draft?.locationId ?? '');
  const [autoReverseOn, setAutoReverseOn] = useState(draft?.autoReverseOn ?? '');
  const [lines, setLines] = useState<Line[]>(() =>
    draft
      ? draft.lines.map((l) => ({
          key: nextKey++,
          accountId: l.accountId,
          debit: l.debitMinor ? (l.debitMinor / 100).toFixed(2) : '',
          credit: l.creditMinor ? (l.creditMinor / 100).toFixed(2) : '',
          memo: l.memo ?? '',
        }))
      : [blank(), blank()],
  );
  const set = (key: number, patch: Partial<Line>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const parsed = lines.map((l) => ({ ...l, d: cents(l.debit), c: cents(l.credit) }));
  const invalid = parsed.some((l) => l.d === null || l.c === null);
  const debits = parsed.reduce((s, l) => s + (l.d ?? 0), 0);
  const credits = parsed.reduce((s, l) => s + (l.c ?? 0), 0);
  const used = parsed.filter((l) => l.accountId || l.d || l.c);
  const balanced = !invalid && debits === credits && debits > 0;
  const complete =
    used.length >= 2 &&
    used.every((l) => l.accountId && (l.d ?? 0) > 0 !== (l.c ?? 0) > 0) &&
    description.trim() !== '';
  const big = needsSecondApprover(Math.max(debits, credits));
  const busy = fetcher.state !== 'idle';

  const send = (submit: boolean) =>
    fetcher.submit(
      {
        payload: JSON.stringify({
          businessId,
          draftId: draft?.id ?? null,
          body: {
            entryDate,
            description: description.trim() || 'Draft journal',
            note: note.trim() || null,
            locationId: locationId || null,
            autoReverseOn: autoReverseOn || null,
            submit,
            lines: used.map((l) => ({
              accountId: l.accountId,
              debitMinor: l.d ?? 0,
              creditMinor: l.c ?? 0,
              memo: l.memo.trim() || null,
            })),
          },
        } satisfies Payload),
      },
      { method: 'post' },
    );

  return (
    <div className="grid gap-3">
      <PageHeader
        description="Manual journal · posts to the ledger and cannot be edited, only reversed"
        actions={
          <>
            <Button
              variant="outline"
              disabled={busy || used.length === 0}
              onClick={() => send(false)}
            >
              Save draft
            </Button>
            <Button disabled={busy || !balanced || !complete} onClick={() => send(true)}>
              {big ? 'Send for approval' : 'Post journal'}
            </Button>
          </>
        }
      />
      <div className="grid items-start gap-2 md:grid-cols-4">
        <Field label="Posting date" htmlFor="je-date">
          <input
            id="je-date"
            type="date"
            value={entryDate}
            onChange={(e) => setEntryDate(e.target.value)}
            className={inputClass}
          />
        </Field>
        <Field label="Reference" htmlFor="je-description">
          <input
            id="je-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Accrual · December rent"
            maxLength={120}
            className={inputClass}
          />
        </Field>
        <Field label="Location" htmlFor="je-location">
          <select
            id="je-location"
            value={locationId}
            onChange={(e) => setLocationId(e.target.value)}
            className={selectClass}
          >
            <option value="">Whole business</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </Field>
        <Field
          label="Auto-reverse"
          htmlFor="je-reverse"
          hint="Optional: posts the opposite entry on this day."
        >
          <input
            id="je-reverse"
            type="date"
            value={autoReverseOn}
            min={entryDate}
            onChange={(e) => setAutoReverseOn(e.target.value)}
            className={inputClass}
          />
        </Field>
      </div>
      <Card className="overflow-hidden p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-[34%]">Account</TableHead>
              <TableHead>Memo</TableHead>
              <TableHead className="w-[150px] text-right">Debit</TableHead>
              <TableHead className="w-[150px] text-right">Credit</TableHead>
              <TableHead className="w-6">
                <span className="sr-only">Remove</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {lines.map((l, i) => (
              <TableRow key={l.key}>
                <TableCell>
                  <select
                    aria-label={`Account of line ${i + 1}`}
                    value={l.accountId}
                    onChange={(e) => set(l.key, { accountId: e.target.value })}
                    className={selectClass}
                  >
                    <option value="">Choose an account</option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label}
                      </option>
                    ))}
                  </select>
                </TableCell>
                <TableCell>
                  <input
                    aria-label={`Memo of line ${i + 1}`}
                    value={l.memo}
                    onChange={(e) => set(l.key, { memo: e.target.value })}
                    maxLength={200}
                    className={inputClass}
                  />
                </TableCell>
                <TableCell>
                  <input
                    aria-label={`Debit of line ${i + 1}`}
                    inputMode="decimal"
                    value={l.debit}
                    placeholder="—"
                    onChange={(e) =>
                      set(l.key, {
                        debit: e.target.value,
                        ...(e.target.value ? { credit: '' } : {}),
                      })
                    }
                    className={cn(inputClass, 'text-right tabular-nums')}
                  />
                </TableCell>
                <TableCell>
                  <input
                    aria-label={`Credit of line ${i + 1}`}
                    inputMode="decimal"
                    value={l.credit}
                    placeholder="—"
                    onChange={(e) =>
                      set(l.key, {
                        credit: e.target.value,
                        ...(e.target.value ? { debit: '' } : {}),
                      })
                    }
                    className={cn(inputClass, 'text-right tabular-nums')}
                  />
                </TableCell>
                <TableCell>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove line ${i + 1}`}
                    disabled={lines.length <= 2}
                    onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
                  >
                    <X aria-hidden />
                  </Button>
                </TableCell>
              </TableRow>
            ))}
            <TableRow>
              <TableCell colSpan={5}>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setLines((ls) => [...ls, blank()])}
                  disabled={lines.length >= 50}
                >
                  <Plus aria-hidden /> Add line
                </Button>
              </TableCell>
            </TableRow>
            <TableRow className="font-semibold">
              <TableCell>Totals</TableCell>
              <TableCell />
              <TableCell className="text-right tabular-nums">{formatMoney(debits)}</TableCell>
              <TableCell className="text-right tabular-nums">{formatMoney(credits)}</TableCell>
              <TableCell />
            </TableRow>
          </TableBody>
        </Table>
      </Card>
      <Field
        label="Description"
        htmlFor="je-note"
        hint="Why, for the approver and the auditor (optional)."
      >
        <textarea
          id="je-note"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={3}
          maxLength={1000}
          className="rounded-md border border-border bg-surface px-1.5 py-1 text-body outline-none focus-visible:ring-2 focus-visible:ring-primary"
        />
      </Field>
      {invalid ? (
        <Banner tone="danger">Amounts are dollars and cents, like 1250.00.</Banner>
      ) : balanced ? (
        <Banner tone="success">
          Balanced. Debits equal credits, difference {formatMoney(0)}.{' '}
          {big
            ? `Over ${formatMoney(MANUAL_ENTRY_APPROVAL_MINOR)}: someone else with finance approval must approve it before it posts.`
            : 'Ready to post.'}
        </Banner>
      ) : debits === 0 && credits === 0 ? (
        <p className="text-body text-muted-foreground">
          Enter the debits and credits. They must be equal before the journal can be posted.
        </p>
      ) : (
        <Banner tone="danger">
          Out of balance by {formatMoney(Math.abs(debits - credits))}. Post is disabled until debits
          equal credits.
        </Banner>
      )}
      {fetcher.data && !fetcher.data.ok ? <FormError message={fetcher.data.error} /> : null}
    </div>
  );
}

function Banner({ tone, children }: { tone: 'success' | 'danger'; children: React.ReactNode }) {
  return (
    <p
      role="status"
      className={cn(
        'flex items-center gap-1 rounded-md px-2 py-1.5 text-body',
        tone === 'success' ? 'bg-success-soft text-success' : 'bg-danger-soft text-danger',
      )}
    >
      {tone === 'success' ? (
        <Check aria-hidden className="size-2 shrink-0" />
      ) : (
        <AlertTriangle aria-hidden className="size-2 shrink-0" />
      )}
      {children}
    </p>
  );
}
