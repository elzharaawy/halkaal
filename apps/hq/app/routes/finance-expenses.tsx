import {
  EXPENSE_SOURCES,
  expensePaidFrom,
  journalSourceLabel,
  newId,
  RECEIPT_MAX_BYTES,
  RECEIPT_TYPES,
  type ExpenseList,
  type ExpensePaidFrom,
  type ExpenseRow,
} from '@tably/domain';
import {
  Button,
  Card,
  Input,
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
import { Paperclip, Plus } from 'lucide-react';
import { useState, type ChangeEvent } from 'react';
import { Link, useFetcher } from 'react-router';
import {
  Field,
  FormError,
  TextField,
  fail,
  useDialogState,
  usePermissions,
  type ActionResult,
} from '../components/bits';
import { FinanceBar } from '../components/finance-bar';
import { DialogButtons, PostsNote, UndoCell } from '../components/money-bar';
import { Pager } from '../components/pager';
import { selectClass } from '../components/po-form';
import { QuerySelect } from '../components/sales-report-bar';
import { send, text, undo } from '../lib/bank.server';
import { sourceTone } from '../lib/finance';
import { loadExpenses } from '../lib/finance.server';
import { formatMoney, parseMajor } from '../lib/money';
import { shrinkPhoto } from '../lib/photo';
import { day, money } from '../lib/reports';
import { daysLabel } from '../lib/sales-report';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/finance-expenses';

export const meta: Route.MetaFunction = () => [{ title: 'Expenses · Tably HQ' }];
export const handle: PageHandle = { section: 'Finance', title: 'Expenses' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadExpenses(request, context);
}

const TOO_LARGE = 'The photo is larger than 5 MB';
const ID = /^[0-9a-f-]{36}$/;

/** The photo a form sent, base64; undefined when it has none, null when it is too large. */
async function photoOf(form: FormData): Promise<string | null | undefined> {
  const file = form.get('photo');
  if (!(file instanceof File) || file.size === 0) return undefined;
  if (file.size > RECEIPT_MAX_BYTES) return null;
  return Buffer.from(await file.arrayBuffer()).toString('base64');
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const intent = text(form, 'intent');
  if (intent === 'undo') return undo(context, form);
  const id = text(form, 'id');
  if (!ID.test(id)) return fail('Something went wrong');
  const photo = await photoOf(form);
  if (photo === null) return fail(TOO_LARGE);
  if (intent === 'receipt')
    return photo ? send(context, `/expenses/${id}/receipt`, { photo }) : fail('Choose a photo');
  const businessId = text(form, 'businessId');
  if (!ID.test(businessId)) return fail('Something went wrong');
  const amountMinor = parseMajor(text(form, 'amount'));
  if (amountMinor === null || amountMinor <= 0) return fail('Enter an amount like 42.50');
  if (!text(form, 'accountId')) return fail('Choose a category');
  return send(context, `/businesses/${businessId}/expenses`, {
    id,
    locationId: text(form, 'locationId'),
    paidOn: text(form, 'paidOn'),
    accountId: text(form, 'accountId'),
    amountMinor,
    paidFrom: text(form, 'paidFrom') === 'drawer' ? 'drawer' : 'bank',
    note: text(form, 'note') || null,
    ...(photo ? { photo } : {}),
  });
}

/** Swaps a big phone photo for a smaller copy before it is sent. */
async function shrinkInput(input: HTMLInputElement) {
  const file = input.files?.[0];
  if (!file) return;
  const small = await shrinkPhoto(file);
  // Another photo may have been chosen meanwhile.
  if (small === file || input.files?.[0] !== file) return;
  const files = new DataTransfer();
  files.items.add(small);
  input.files = files.files;
}

const DRAWER_NOTE: Record<ExpenseList['places'][number]['drawer'], string | undefined> = {
  open: undefined,
  closed: 'The drawer there is closed: open it to pay in cash.',
  counted: 'The drawer there is counted: open the next one to pay in cash.',
  relay: 'That drawer runs on the Relay: take the cash out on a tablet instead.',
};

function ExpenseForm({
  list,
  locationId,
  fetcher,
}: {
  list: ExpenseList;
  locationId: string;
  fetcher: ReturnType<typeof useFetcher<typeof action>>;
}) {
  // One id per opened form: sent twice, it is still one expense.
  const [id] = useState(() => newId());
  const [placeId, setPlaceId] = useState(
    list.places.find((p) => p.id === locationId)?.id ?? list.places[0]?.id ?? '',
  );
  const place = list.places.find((p) => p.id === placeId);
  const [paidOn, setPaidOn] = useState(place?.today ?? '');
  const [from, setFrom] = useState<ExpensePaidFrom>('bank');
  const [accountId, setAccountId] = useState('');
  const [amount, setAmount] = useState('');
  const [shrinking, setShrinking] = useState(false);
  const minor = parseMajor(amount) ?? 0;
  const category = list.categories.find((c) => c.id === accountId);
  const drawer = from === 'drawer' && place?.drawer === 'open';
  const pick = (e: ChangeEvent<HTMLInputElement>) => {
    setShrinking(true);
    void shrinkInput(e.currentTarget).finally(() => setShrinking(false));
  };
  return (
    <fetcher.Form method="post" encType="multipart/form-data" className="grid gap-2">
      <input type="hidden" name="intent" value="record" />
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="businessId" value={list.businessId} />
      {list.places.length > 1 ? (
        <Field label="Location" htmlFor="expense-location">
          <select
            id="expense-location"
            name="locationId"
            className={selectClass}
            value={placeId}
            onChange={(e) => {
              setPlaceId(e.target.value);
              setFrom('bank');
            }}
          >
            {list.places.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
      ) : (
        <input type="hidden" name="locationId" value={placeId} />
      )}
      <div className="grid gap-2 sm:grid-cols-2">
        <TextField
          id="expense-date"
          name="paidOn"
          type="date"
          label="Date"
          // Cash leaves the drawer today; the field shows it.
          value={drawer ? (place?.today ?? '') : paidOn}
          readOnly={drawer}
          max={place?.today}
          onChange={(e) => setPaidOn(e.target.value)}
          hint={list.lockedThrough ? `Books are locked to ${day(list.lockedThrough)}` : undefined}
          required
        />
        <TextField
          id="expense-amount"
          name="amount"
          label="Amount"
          inputMode="decimal"
          placeholder="42.50"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          required
        />
      </div>
      <Field label="Category" htmlFor="expense-category">
        <select
          id="expense-category"
          name="accountId"
          className={selectClass}
          value={accountId}
          onChange={(e) => setAccountId(e.target.value)}
          required
        >
          <option value="">Choose…</option>
          {list.categories
            .filter((c) => c.open)
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
        </select>
      </Field>
      <p className="-mt-1 text-xs text-muted-foreground">
        Categories are your expense accounts:{' '}
        <Link to="/finance/accounts" className="underline">
          add one in the chart of accounts
        </Link>
        .
      </p>
      <Field
        label="Paid from"
        htmlFor="expense-from"
        hint={
          drawer ? 'A paid-out on the drawer count, today.' : place && DRAWER_NOTE[place.drawer]
        }
      >
        <select
          id="expense-from"
          name="paidFrom"
          className={selectClass}
          value={drawer ? 'drawer' : 'bank'}
          onChange={(e) => setFrom(e.target.value as ExpensePaidFrom)}
        >
          <option value="bank">Bank</option>
          <option value="drawer" disabled={place?.drawer !== 'open'}>
            Cash drawer
          </option>
        </select>
      </Field>
      <TextField
        id="expense-note"
        name="note"
        label="Note (optional)"
        maxLength={200}
        placeholder="What it was for"
      />
      <Field label="Receipt photo (optional)" htmlFor="expense-photo">
        <Input
          id="expense-photo"
          name="photo"
          type="file"
          className="py-1"
          accept={RECEIPT_TYPES.join(',')}
          onChange={pick}
        />
      </Field>
      {minor > 0 && category ? (
        <PostsNote>
          Posts: {category.name} +{formatMoney(minor)} · {drawer ? 'Cash on hand' : 'Bank'} −
          {formatMoney(minor)}
        </PostsNote>
      ) : null}
      <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
      <DialogButtons busy={fetcher.state !== 'idle' || shrinking}>Record expense</DialogButtons>
    </fetcher.Form>
  );
}

function RecordExpense({ list, locationId }: { list: ExpenseList; locationId: string }) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button>
          <Plus aria-hidden /> Record expense
        </Button>
      </ModalTrigger>
      <ModalContent
        title="Record expense"
        description="Something already paid. A supplier's bill still to pay goes under Purchasing > Bills."
      >
        <ExpenseForm list={list} locationId={locationId} fetcher={fetcher} />
      </ModalContent>
    </Modal>
  );
}

/** The photo, or a way to add the one that was forgotten. */
function Receipt({ row, canManage }: { row: ExpenseRow; canManage: boolean }) {
  const fetcher = useFetcher<typeof action>();
  const e = row.expense;
  if (!e || row.isReversal) return null;
  if (e.hasReceipt)
    return (
      <a
        href={`/finance/expenses/${e.id}/receipt`}
        target="_blank"
        rel="noreferrer"
        className="flex items-center gap-0.5 text-primary hover:underline"
      >
        <Paperclip className="size-2" aria-hidden /> Receipt
      </a>
    );
  if (!canManage || e.undone) return null;
  return (
    <fetcher.Form method="post" encType="multipart/form-data">
      <input type="hidden" name="intent" value="receipt" />
      <input type="hidden" name="id" value={e.id} />
      <label className="cursor-pointer text-body-sm text-muted-foreground underline focus-within:text-primary">
        {fetcher.state === 'idle' ? 'Add photo' : 'Adding…'}
        <input
          type="file"
          name="photo"
          className="sr-only"
          accept={RECEIPT_TYPES.join(',')}
          onChange={(ev) => {
            const input = ev.currentTarget;
            void shrinkInput(input).finally(() => fetcher.submit(input.form));
          }}
        />
      </label>
      <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
    </fetcher.Form>
  );
}

export default function ExpensesPage({ loaderData }: Route.ComponentProps) {
  const { list, range, locationId, anchorId, choices, category, source } = loaderData;
  const canManage = usePermissions().includes('finance:manage');
  const top = list.byCategory[0];
  return (
    <div className="grid gap-3">
      <FinanceBar
        tab="Expenses"
        locationId={locationId}
        choices={choices}
        exportPath="/finance/export/expenses"
        range={{ range, from: list.from, to: list.to }}
        actions={
          canManage ? (
            <RecordExpense list={list} locationId={locationId === 'all' ? anchorId : locationId} />
          ) : null
        }
        aside={
          <p className="text-body-lg text-muted-foreground">{daysLabel(list.from, list.to)}</p>
        }
      />
      <div className="grid gap-2 md:grid-cols-3">
        <StatTile
          label="Expenses"
          value={money(list.totalMinor)}
          detail="As on the profit and loss, cost of sales aside"
        />
        <StatTile
          label="Largest category"
          value={top ? money(top.amountMinor) : '–'}
          detail={top?.name ?? 'Nothing on these days'}
        />
        <StatTile
          label="Lines"
          value={list.total.toLocaleString('en-US')}
          detail="Recorded here, bills, drawer, payroll and the journal"
        />
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <QuerySelect
          key={`category-${category}`}
          id="expenses-category"
          name="category"
          label="Category"
          value={category ?? ''}
          options={[
            { value: '', label: 'All categories' },
            ...list.categories.map((c) => ({ value: c.id, label: c.name })),
          ]}
        />
        <QuerySelect
          key={`source-${source}`}
          id="expenses-source"
          name="source"
          label="Source"
          value={source ?? ''}
          options={[
            { value: '', label: 'All sources' },
            ...Object.entries(EXPENSE_SOURCES).map(([value, s]) => ({ value, label: s.label })),
          ]}
        />
      </div>
      <Card className="overflow-hidden p-0">
        <Table aria-label="Expenses">
          <TableHeader>
            <TableRow>
              <TableHead>Date</TableHead>
              <TableHead>Category</TableHead>
              <TableHead>Description</TableHead>
              <TableHead>Location</TableHead>
              <TableHead>Source</TableHead>
              <TableHead>Paid from</TableHead>
              <TableHead>Receipt</TableHead>
              <TableHead className="text-right">Amount</TableHead>
              <TableHead>
                <span className="sr-only">Undo</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={9} className="py-4 text-center text-muted-foreground">
                  No expenses {category || source ? 'match these filters' : 'on these days'}.
                </TableCell>
              </TableRow>
            ) : null}
            {list.rows.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="whitespace-nowrap">{day(r.entryDate)}</TableCell>
                <TableCell>{r.category}</TableCell>
                <TableCell>
                  <Link to={`/finance/journal/${r.entryId}`} className="hover:underline">
                    {r.description}
                  </Link>
                  {r.expense && !r.isReversal ? (
                    <span className="block text-body-sm text-muted-foreground">
                      {r.expense.byName}
                    </span>
                  ) : null}
                </TableCell>
                <TableCell>{r.locationName ?? '–'}</TableCell>
                <TableCell>
                  <StatusPill tone={sourceTone(r.sourceType)}>
                    {r.isReversal ? 'Reversal' : journalSourceLabel(r.sourceType)}
                  </StatusPill>
                </TableCell>
                <TableCell>{expensePaidFrom(r) || '–'}</TableCell>
                <TableCell>
                  <Receipt row={r} canManage={canManage} />
                </TableCell>
                <TableCell className="text-right whitespace-nowrap tabular-nums">
                  {money(r.amountMinor)}
                </TableCell>
                <TableCell className="text-right">
                  {r.expense && !r.isReversal ? (
                    <UndoCell
                      undone={r.expense.undone}
                      path={`/expenses/${r.expense.id}`}
                      what="expense"
                      canManage={canManage}
                    />
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
      <Pager list={list} shown={list.rows.length} />
    </div>
  );
}
