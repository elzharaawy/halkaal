import { addDays, type BankOverview } from '@tably/domain';
import {
  Button,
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
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useFetcher } from 'react-router';
import {
  Field,
  FormError,
  PageHeader,
  TextField,
  fail,
  useDialogState,
  usePermissions,
  type ActionResult,
} from '../components/bits';
import {
  DialogButtons,
  MoneyTabs,
  PostsNote,
  span,
  UndoCell,
  undoneClass,
} from '../components/money-bar';
import { selectClass } from '../components/po-form';
import { useClockOf } from '../components/location-clock';
import { apiOrThrow } from '../lib/api.server';
import { send, text, undo } from '../lib/bank.server';
import { financeQuery } from '../lib/finance.server';
import { formatMoney, parseMajor, toMajor } from '../lib/money';
import { day, money } from '../lib/reports';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/finance-bank';

export const meta: Route.MetaFunction = () => [{ title: 'Bank & payouts · Tably HQ' }];
export const handle: PageHandle = { section: 'Finance', title: 'Bank & payouts' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const { businessId } = await financeQuery(request, context);
  const bank = await apiOrThrow<BankOverview>(context, `/businesses/${businessId}/bank`);
  return { bank };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const intent = text(form, 'intent');
  if (intent === 'undo') return undo(context, form);
  const { businessId } = await financeQuery(request, context);
  const amountMinor = parseMajor(text(form, 'amount'));
  if (amountMinor === null || amountMinor <= 0) return fail('Enter an amount like 1250.00');
  const common = {
    locationId: text(form, 'locationId'),
    paidOn: text(form, 'paidOn'),
    reference: text(form, 'reference') || null,
  };
  if (intent === 'deposit')
    return send(context, `/businesses/${businessId}/bank-deposits`, {
      ...common,
      amountMinor,
      shiftIds: form.getAll('shiftId').map(String),
    });
  if (intent === 'payout') {
    const feesMinor = parseMajor(text(form, 'fees') || '0');
    if (feesMinor === null || feesMinor < 0) return fail('Enter the fees like 73.36');
    return send(context, `/businesses/${businessId}/card-settlements`, {
      ...common,
      from: text(form, 'from'),
      to: text(form, 'to'),
      grossMinor: amountMinor,
      feesMinor,
    });
  }
  return fail('Something went wrong');
}

type Place = BankOverview['locations'][number];

function LocationSelect({
  id,
  places,
  value,
  onChange,
}: {
  id: string;
  places: Place[];
  value: string;
  onChange: (id: string) => void;
}) {
  if (places.length === 1) return <input type="hidden" name="locationId" value={value} />;
  return (
    <Field label="Location" htmlFor={id}>
      <select
        id={id}
        name="locationId"
        className={selectClass}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {places.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </Field>
  );
}

function PayoutForm({ places, close }: { places: Place[]; close: ReturnType<typeof useFetcher> }) {
  const first = places.find((p) => p.cardDays.length > 0) ?? places[0]!;
  const [placeId, setPlaceId] = useState(first.id);
  const place = places.find((p) => p.id === placeId)!;
  /** What the open days suggest for a location: all of them, in full. */
  const suggest = (p: Place) => ({
    from: p.cardDays[0]?.day ?? addDays(p.today, -1),
    to: p.cardDays[p.cardDays.length - 1]?.day ?? p.today,
    amount: p.cardMinor > 0 ? toMajor(p.cardMinor) : '',
  });
  const [form, setForm] = useState({ ...suggest(first), fees: '' });
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const held = (from: string, to: string) =>
    place.cardDays
      .filter((d) => d.day >= from && d.day <= to)
      .reduce((s, d) => s + d.amountMinor, 0);
  const setSpan = (from: string, to: string) => {
    const minor = held(from, to);
    set({ from, to, ...(minor > 0 ? { amount: toMajor(minor) } : {}) });
  };
  const gross = parseMajor(form.amount) ?? 0;
  const fees = parseMajor(form.fees || '0') ?? 0;
  const result = close.data as ActionResult | undefined;
  return (
    <close.Form method="post" className="grid gap-2">
      <input type="hidden" name="intent" value="payout" />
      <LocationSelect
        id="payout-location"
        places={places}
        value={placeId}
        onChange={(id) => {
          setPlaceId(id);
          set(suggest(places.find((p) => p.id === id)!));
        }}
      />
      <div className="grid grid-cols-2 gap-2">
        <TextField
          id="payout-from"
          name="from"
          label="Card sales from"
          type="date"
          value={form.from}
          onChange={(e) => setSpan(e.target.value, form.to)}
          required
        />
        <TextField
          id="payout-to"
          name="to"
          label="to"
          type="date"
          value={form.to}
          onChange={(e) => setSpan(form.from, e.target.value)}
          required
        />
      </div>
      <TextField
        id="payout-amount"
        name="amount"
        label="Card sales paid out"
        inputMode="decimal"
        hint={`Card clearing holds ${formatMoney(held(form.from, form.to))} for those days`}
        value={form.amount}
        onChange={(e) => set({ amount: e.target.value })}
        required
      />
      <div className="grid grid-cols-2 gap-2">
        <TextField
          id="payout-fees"
          name="fees"
          label="Processor fees"
          inputMode="decimal"
          value={form.fees}
          placeholder="0.00"
          onChange={(e) => set({ fees: e.target.value })}
        />
        <Field label="Paid to the bank" htmlFor="payout-net">
          <output
            id="payout-net"
            className="flex h-4.5 items-center rounded-md border bg-muted px-1.5 text-body font-semibold tabular-nums"
          >
            {formatMoney(Math.max(gross - fees, 0))}
          </output>
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <TextField
          // A new location means its own trading day: start the field again from it.
          key={place.id}
          id="payout-paid"
          name="paidOn"
          label="Reached the bank on"
          type="date"
          defaultValue={place.today}
          max={place.today}
          required
        />
        <TextField id="payout-ref" name="reference" label="Reference (optional)" maxLength={60} />
      </div>
      <PostsNote>
        Posts: Bank +{formatMoney(Math.max(gross - fees, 0))} · Card fees +{formatMoney(fees)} ·
        Card clearing −{formatMoney(gross)}
      </PostsNote>
      <FormError message={result && !result.ok ? result.error : null} />
      <DialogButtons busy={close.state !== 'idle'}>Record payout</DialogButtons>
    </close.Form>
  );
}

function PayoutDialog({ places }: { places: Place[] }) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button>
          <Plus aria-hidden /> Record card payout
        </Button>
      </ModalTrigger>
      <ModalContent
        title="Record card payout"
        description="From the processor's payout email or bank statement. A file import can come later."
      >
        <PayoutForm places={places} close={fetcher} />
      </ModalContent>
    </Modal>
  );
}

function DepositForm({ places, close }: { places: Place[]; close: ReturnType<typeof useFetcher> }) {
  const clockOf = useClockOf();
  const first = places.find((p) => p.cashMinor > 0) ?? places[0]!;
  const [placeId, setPlaceId] = useState(first.id);
  const place = places.find((p) => p.id === placeId)!;
  const total = (p: Place, ids: ReadonlySet<string>) =>
    // A later drawer that closed below its float was topped up from these: only what is left can go.
    Math.min(
      p.cashMinor,
      p.drawers.filter((d) => ids.has(d.id)).reduce((s, d) => s + d.takingsMinor, 0),
    );
  const all = (p: Place) => new Set(p.drawers.map((d) => d.id));
  const typed = (minor: number) => (minor > 0 ? toMajor(minor) : '');
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => all(first));
  const [amount, setAmount] = useState(() => typed(total(first, all(first))));
  const pick = (p: Place, ids: ReadonlySet<string>) => {
    setPicked(ids);
    setAmount(typed(total(p, ids)));
  };
  const minor = parseMajor(amount) ?? 0;
  const result = close.data as ActionResult | undefined;
  return (
    <close.Form method="post" className="grid gap-2">
      <input type="hidden" name="intent" value="deposit" />
      <LocationSelect
        id="deposit-location"
        places={places}
        value={placeId}
        onChange={(id) => {
          const p = places.find((x) => x.id === id)!;
          setPlaceId(id);
          pick(p, all(p));
        }}
      />
      {place.drawers.length ? (
        <fieldset className="grid gap-0.5">
          <legend className="pb-0.5 text-body-sm font-medium">
            Closed drawers in this deposit
          </legend>
          <div className="grid max-h-20 gap-0.5 overflow-auto rounded-md border p-1">
            {place.drawers.map((d) => (
              <label key={d.id} className="flex items-center gap-1 text-body">
                <input
                  type="checkbox"
                  name="shiftId"
                  value={d.id}
                  checked={picked.has(d.id)}
                  onChange={(e) => {
                    const next = new Set(picked);
                    if (e.target.checked) next.add(d.id);
                    else next.delete(d.id);
                    pick(place, next);
                  }}
                />
                <span className="flex-1">
                  {d.name} · {day(clockOf(place.id).isoDay(d.closedAt))}
                </span>
                <span className="tabular-nums">{formatMoney(d.takingsMinor)}</span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : (
        <p className="text-body text-muted-foreground">Every closed drawer here is deposited.</p>
      )}
      <TextField
        id="deposit-amount"
        name="amount"
        label="Amount deposited"
        inputMode="decimal"
        hint={`${formatMoney(place.cashMinor)} is waiting at ${place.name}`}
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
        required
      />
      <div className="grid grid-cols-2 gap-2">
        <TextField
          // A new location means its own trading day: start the field again from it.
          key={place.id}
          id="deposit-paid"
          name="paidOn"
          label="Deposited on"
          type="date"
          defaultValue={place.today}
          max={place.today}
          required
        />
        <TextField
          id="deposit-ref"
          name="reference"
          label="Slip number (optional)"
          maxLength={60}
        />
      </div>
      <PostsNote>
        Posts: Bank +{formatMoney(minor)} · Cash in transit −{formatMoney(minor)}
      </PostsNote>
      <FormError message={result && !result.ok ? result.error : null} />
      <DialogButtons busy={close.state !== 'idle'}>Record deposit</DialogButtons>
    </close.Form>
  );
}

function DepositDialog({ places }: { places: Place[] }) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline">Record cash deposit</Button>
      </ModalTrigger>
      <ModalContent
        title="Record cash deposit"
        description="Cash from closed drawers taken to the bank. The float stays in the drawer."
      >
        <DepositForm places={places} close={fetcher} />
      </ModalContent>
    </Modal>
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export default function BankPage({ loaderData }: Route.ComponentProps) {
  const { bank } = loaderData;
  const canManage = usePermissions().includes('finance:manage');
  const places = bank.locations;
  const sum = (pick: (p: Place) => number) => places.reduce((s, p) => s + pick(p), 0);
  const days = new Set(places.flatMap((p) => p.cardDays.map((d) => d.day))).size;
  const many = places.length > 1;
  const empty = (cols: number, message: string) => (
    <TableRow>
      <TableCell colSpan={cols} className="text-center text-muted-foreground">
        {message}
      </TableCell>
    </TableRow>
  );
  return (
    <div className="grid gap-3">
      <PageHeader
        description="Card sales and cash on their way to the bank, all locations."
        actions={
          canManage && places.length > 0 ? (
            <>
              <DepositDialog places={places} />
              <PayoutDialog places={places} />
            </>
          ) : undefined
        }
      />
      <MoneyTabs tab="Bank & payouts" />
      <div className="grid gap-2 md:grid-cols-3">
        <StatTile
          label="Card sales not paid out"
          value={money(sum((p) => p.cardMinor))}
          detail={`1010 Card clearing · ${plural(days, 'trading day')}`}
        />
        <StatTile
          label="Cash not deposited"
          value={money(sum((p) => p.cashMinor))}
          detail={`1020 Cash in transit · ${plural(
            sum((p) => p.drawers.length),
            'closed drawer',
          )}`}
        />
        <StatTile
          label="Card fees this month"
          value={formatMoney(bank.feesMinor)}
          detail={`6400${
            bank.feesOnMinor > 0
              ? ` · ${((bank.feesMinor / bank.feesOnMinor) * 100).toFixed(2)}% of card sales`
              : ''
          }`}
        />
      </div>
      <Table aria-label="Card payouts">
        <TableHeader>
          <TableRow>
            <TableHead>Paid out</TableHead>
            <TableHead>Covers</TableHead>
            {many ? <TableHead>Location</TableHead> : null}
            <TableHead className="text-right">Card sales</TableHead>
            <TableHead className="text-right">Fees</TableHead>
            <TableHead className="text-right">To the bank</TableHead>
            <TableHead>Reference</TableHead>
            <TableHead>Recorded by</TableHead>
            <TableHead>
              <span className="sr-only">Undo</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {bank.settlements.length === 0 ? empty(many ? 9 : 8, 'No card payouts yet.') : null}
          {bank.settlements.map((s) => (
            <TableRow key={s.id} className={undoneClass(s.undone)}>
              <TableCell>{day(s.entryDate)}</TableCell>
              <TableCell>{span(s.from, s.to)}</TableCell>
              {many ? <TableCell>{s.locationName}</TableCell> : null}
              <TableCell className="text-right tabular-nums">{formatMoney(s.grossMinor)}</TableCell>
              <TableCell className="text-right tabular-nums">{formatMoney(s.feesMinor)}</TableCell>
              <TableCell className="text-right tabular-nums">{formatMoney(s.netMinor)}</TableCell>
              <TableCell>{s.reference ?? '–'}</TableCell>
              <TableCell>{s.byName}</TableCell>
              <TableCell className="text-right">
                <UndoCell
                  undone={s.undone}
                  path={`/card-settlements/${s.id}`}
                  what="card payout"
                  canManage={canManage}
                />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <Table aria-label="Cash deposits">
        <TableHeader>
          <TableRow>
            <TableHead>Deposited</TableHead>
            {many ? <TableHead>Location</TableHead> : null}
            <TableHead>Drawers</TableHead>
            <TableHead className="text-right">To the bank</TableHead>
            <TableHead>Slip</TableHead>
            <TableHead>Recorded by</TableHead>
            <TableHead>
              <span className="sr-only">Undo</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {bank.deposits.length === 0 ? empty(many ? 7 : 6, 'No cash deposits yet.') : null}
          {bank.deposits.map((d) => (
            <TableRow key={d.id} className={undoneClass(d.undone)}>
              <TableCell>{day(d.entryDate)}</TableCell>
              {many ? <TableCell>{d.locationName}</TableCell> : null}
              <TableCell>{d.shifts ? plural(d.shifts, 'drawer') : '–'}</TableCell>
              <TableCell className="text-right tabular-nums">
                {formatMoney(d.amountMinor)}
              </TableCell>
              <TableCell>{d.reference ?? '–'}</TableCell>
              <TableCell>{d.byName}</TableCell>
              <TableCell className="text-right">
                <UndoCell
                  undone={d.undone}
                  path={`/bank-deposits/${d.id}`}
                  what="cash deposit"
                  canManage={canManage}
                />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
