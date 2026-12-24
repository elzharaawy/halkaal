import type { TipPayoutMethod, TipsReport } from '@tably/domain';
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
  UndoCell,
  undoneClass,
} from '../components/money-bar';
import { selectClass } from '../components/po-form';
import { QuerySelect } from '../components/sales-report-bar';
import { apiOrThrow } from '../lib/api.server';
import { send, text, undo } from '../lib/bank.server';
import { financeQuery } from '../lib/finance.server';
import { formatMoney, parseMajor, toMajor } from '../lib/money';
import { day, money } from '../lib/reports';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/finance-tips';

export const meta: Route.MetaFunction = () => [{ title: 'Tips · Tably HQ' }];
export const handle: PageHandle = { section: 'Finance', title: 'Tips' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const f = await financeQuery(request, context);
  // Tips are held per location: the one asked for, else the one HQ is on.
  const venues = f.venues;
  if (venues.length === 0) throw new Response('Add a location first', { status: 404 });
  const locationId =
    venues.find((v) => v.id === f.locationId)?.id ??
    venues.find((v) => v.id === f.anchorId)?.id ??
    venues[0]!.id;
  const tips = await apiOrThrow<TipsReport>(context, `/locations/${locationId}/tips`);
  return { tips, venues };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  if (text(form, 'intent') === 'undo') return undo(context, form);
  const amountMinor = parseMajor(text(form, 'amount'));
  if (amountMinor === null || amountMinor <= 0) return fail('Enter an amount like 142.10');
  return send(context, `/locations/${text(form, 'locationId')}/tip-payouts`, {
    membershipId: text(form, 'membershipId'),
    amountMinor,
    method: text(form, 'method') === 'bank' ? 'bank' : 'cash',
  });
}

const DRAWER_NOTE: Record<TipsReport['drawer'], string | null> = {
  open: null,
  closed: 'The drawer is closed: open it to pay in cash.',
  counted: 'The drawer is counted: close it and open the next one to pay in cash.',
  relay: 'This drawer runs on the Relay, so HQ cannot take cash from it: pay by bank transfer.',
};

function PayoutDialog({ tips }: { tips: TipsReport }) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const owed = tips.staff.filter((s) => s.owedMinor > 0);
  const [who, setWho] = useState(owed[0]?.membershipId ?? '');
  const [amount, setAmount] = useState(owed[0] ? toMajor(owed[0].owedMinor) : '');
  const [method, setMethod] = useState<TipPayoutMethod>(tips.drawer === 'open' ? 'cash' : 'bank');
  const minor = parseMajor(amount) ?? 0;
  const cash = method === 'cash';
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button disabled={owed.length === 0}>Pay out tips</Button>
      </ModalTrigger>
      <ModalContent
        title="Pay out tips"
        description={
          cash
            ? `Cash from the open drawer at ${tips.locationName}. It shows as a paid-out on the drawer count.`
            : `A bank transfer from ${tips.locationName}'s account. Record it once you have sent it.`
        }
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="pay" />
          <input type="hidden" name="locationId" value={tips.locationId} />
          <Field label="Staff member" htmlFor="tip-who">
            <select
              id="tip-who"
              name="membershipId"
              className={selectClass}
              value={who}
              onChange={(e) => {
                setWho(e.target.value);
                const p = owed.find((s) => s.membershipId === e.target.value);
                if (p) setAmount(toMajor(p.owedMinor));
              }}
            >
              {owed.map((s) => (
                <option key={s.membershipId} value={s.membershipId}>
                  {s.name} · owed {formatMoney(s.owedMinor)}
                </option>
              ))}
            </select>
          </Field>
          <TextField
            id="tip-amount"
            name="amount"
            label="Amount"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            required
          />
          <Field
            label="Paid from"
            htmlFor="tip-method"
            hint={DRAWER_NOTE[tips.drawer] ?? undefined}
          >
            <select
              id="tip-method"
              name="method"
              className={selectClass}
              value={method}
              onChange={(e) => setMethod(e.target.value as TipPayoutMethod)}
            >
              <option value="cash" disabled={tips.drawer !== 'open'}>
                Cash drawer
              </option>
              <option value="bank">Bank transfer</option>
            </select>
          </Field>
          <PostsNote>
            Posts: Tips payable −{formatMoney(minor)} · {cash ? 'Cash on hand' : 'Bank'} −
            {formatMoney(minor)} (not an expense: the tips were never ours)
          </PostsNote>
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <DialogButtons busy={fetcher.state !== 'idle'} disabled={minor <= 0}>
            {cash ? `Pay ${formatMoney(minor)} from the drawer` : `Record ${formatMoney(minor)}`}
          </DialogButtons>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

export default function TipsPage({ loaderData }: Route.ComponentProps) {
  const { tips: t, venues } = loaderData;
  const canManage = usePermissions().includes('finance:manage');
  return (
    <div className="grid gap-3">
      <PageHeader
        actions={
          <>
            {venues.length > 1 ? (
              <QuerySelect
                id="tips-location"
                name="location"
                label="Location"
                value={t.locationId}
                options={venues.map((v) => ({ value: v.id, label: v.name }))}
              />
            ) : null}
            {canManage ? (
              // Another location or a payout starts the form again from what is owed now.
              <PayoutDialog key={`${t.locationId}|${t.heldMinor}|${t.drawer}`} tips={t} />
            ) : null}
          </>
        }
      />
      <MoneyTabs tab="Tips" />
      <div className="grid gap-2 md:grid-cols-3">
        <StatTile
          label="Tips held"
          value={money(t.heldMinor)}
          detail={`2200 Tips payable · ${t.locationName}`}
        />
        <StatTile
          label="Earned this week"
          value={money(t.weekCardMinor + t.weekCashMinor)}
          detail={`Card ${money(t.weekCardMinor)} · cash ${money(t.weekCashMinor)}`}
        />
        <StatTile
          label="Paid out this week"
          value={formatMoney(t.weekPaidMinor)}
          detail={`Since ${day(t.weekFrom)}`}
        />
      </div>
      <Table aria-label="Tips per person">
        <TableHeader>
          <TableRow>
            <TableHead>Staff</TableHead>
            <TableHead className="text-right">Earned this week</TableHead>
            <TableHead className="text-right">Paid out this week</TableHead>
            <TableHead className="text-right">Owed</TableHead>
            <TableHead>Last paid</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {t.staff.length === 0 ? (
            <TableRow>
              <TableCell colSpan={5} className="text-center text-muted-foreground">
                No tips at this location yet.
              </TableCell>
            </TableRow>
          ) : null}
          {t.staff.map((s) => (
            <TableRow key={s.membershipId}>
              <TableCell className="font-medium">{s.name}</TableCell>
              <TableCell className="text-right tabular-nums">{money(s.weekEarnedMinor)}</TableCell>
              <TableCell className="text-right tabular-nums">{money(s.weekPaidMinor)}</TableCell>
              <TableCell className="text-right tabular-nums">{money(s.owedMinor)}</TableCell>
              <TableCell>{s.lastPaidOn ? day(s.lastPaidOn) : '–'}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <p className="text-body text-muted-foreground">
        Tips belong to the person who took the payment; they are not pooled. Pay them here from the
        drawer or the bank, or with wages: posting a pay run pays the card tips it includes.
      </p>
      {t.payouts.length ? (
        <Table aria-label="Tip payouts">
          <TableHeader>
            <TableRow>
              <TableHead>Paid on</TableHead>
              <TableHead>Staff</TableHead>
              <TableHead>From</TableHead>
              <TableHead className="text-right">Amount</TableHead>
              <TableHead>By</TableHead>
              <TableHead>
                <span className="sr-only">Undo</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {t.payouts.map((p) => (
              <TableRow key={p.id} className={undoneClass(p.undone)}>
                <TableCell>{day(p.entryDate)}</TableCell>
                <TableCell>{p.staffName}</TableCell>
                <TableCell>
                  {p.method === 'cash'
                    ? 'Cash drawer'
                    : p.method === 'payroll'
                      ? 'Payroll'
                      : 'Bank'}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatMoney(p.amountMinor)}
                </TableCell>
                <TableCell>{p.byName}</TableCell>
                <TableCell className="text-right">
                  {p.method === 'payroll' ? (
                    <span className="text-body-sm text-muted-foreground">In the pay run</span>
                  ) : (
                    <UndoCell
                      undone={p.undone}
                      path={`/tip-payouts/${p.id}`}
                      what="tip payout"
                      canManage={canManage}
                    />
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
    </div>
  );
}
