import { addMonths, formatRate, monthLabel } from '@tably/domain';
import {
  Button,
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
import { useState } from 'react';
import { useFetcher } from 'react-router';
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
import {
  DialogButtons,
  MoneyTabs,
  PostsNote,
  UndoCell,
  undoneClass,
} from '../components/money-bar';
import { QuerySelect } from '../components/sales-report-bar';
import { send, text, undo } from '../lib/bank.server';
import { financeQuery, loadSalesTax } from '../lib/finance.server';
import { countOf } from '../lib/invoices';
import { formatMoney, parseMajor, toMajor } from '../lib/money';
import { day, money } from '../lib/reports';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/finance-sales-tax';

export const meta: Route.MetaFunction = () => [{ title: 'Sales tax · Tably HQ' }];
export const handle: PageHandle = { section: 'Finance', title: 'Sales tax' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadSalesTax(request, context);
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  if (text(form, 'intent') === 'undo') return undo(context, form);
  const { businessId } = await financeQuery(request, context);
  const amountMinor = parseMajor(text(form, 'amount'));
  if (amountMinor === null || amountMinor <= 0) return fail('Enter an amount like 6470.58');
  return send(context, `/businesses/${businessId}/tax-payments`, {
    month: text(form, 'month'),
    paidOn: text(form, 'paidOn'),
    amountMinor,
    reference: text(form, 'reference') || null,
  });
}

function PaymentDialog({
  month,
  dueMinor,
  today,
}: {
  month: string;
  dueMinor: number;
  today: string;
}) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const [amount, setAmount] = useState(toMajor(dueMinor));
  const minor = parseMajor(amount) ?? 0;
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button disabled={dueMinor <= 0}>Record payment</Button>
      </ModalTrigger>
      <ModalContent
        title={`Sales tax for ${monthLabel(month)}`}
        description="Record what you paid the state from the bank. Tably does not file or pay it for you."
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="pay" />
          <input type="hidden" name="month" value={month} />
          <TextField
            id="tax-amount"
            name="amount"
            label="Amount"
            inputMode="decimal"
            hint={`${formatMoney(dueMinor)} is due`}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            required
          />
          <div className="grid grid-cols-2 gap-2">
            <TextField
              id="tax-paid"
              name="paidOn"
              label="Paid on"
              type="date"
              defaultValue={today}
              max={today}
              required
            />
            <TextField
              id="tax-ref"
              name="reference"
              label="Confirmation (optional)"
              maxLength={60}
            />
          </div>
          <PostsNote>
            Posts: Sales tax payable −{formatMoney(minor)} · Bank −{formatMoney(minor)}
          </PostsNote>
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <DialogButtons busy={fetcher.state !== 'idle'}>Record payment</DialogButtons>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

export default function SalesTaxPage({ loaderData }: Route.ComponentProps) {
  const { report: r } = loaderData;
  const canManage = usePermissions().includes('finance:manage');
  const name = monthLabel(r.month).split(' ')[0]!;
  const now = r.today.slice(0, 7);
  const months = Array.from({ length: 24 }, (_, i) => addMonths(now, -i));
  if (!months.includes(r.month)) months.push(r.month);
  return (
    <div className="grid gap-3">
      <PageHeader
        actions={
          <>
            <QuerySelect
              id="tax-month"
              name="month"
              label="Month"
              value={r.month}
              options={months.map((m) => ({ value: m, label: monthLabel(m) }))}
            />
            <ExportMenu
              path="/finance/export/sales-tax"
              query={`month=${r.month}`}
              report="sales-tax"
            />
            {canManage ? (
              // A new month or a payment starts the form again from what is due.
              <PaymentDialog
                key={`${r.month}|${r.dueMinor}`}
                month={r.month}
                dueMinor={r.dueMinor}
                today={r.today}
              />
            ) : null}
          </>
        }
      />
      <MoneyTabs tab="Sales tax" />
      <div className="grid gap-2 md:grid-cols-3">
        <StatTile
          label="Tax collected"
          value={formatMoney(r.collectedMinor)}
          detail={`${name} · all locations`}
        />
        <StatTile
          label="Given back on refunds"
          value={money(-r.refundedMinor || 0)}
          detail={[
            countOf(r.refunds, 'refund'),
            ...(r.creditNotes ? [countOf(r.creditNotes, 'credit note')] : []),
          ].join(', ')}
        />
        <StatTile
          label={`Due for ${name}`}
          value={money(r.dueMinor)}
          detail={`${
            r.paidMinor === 0
              ? 'Not paid yet'
              : r.dueMinor === 0
                ? 'Paid'
                : `${formatMoney(r.paidMinor)} paid`
          } · 2100 Sales tax payable`}
        />
      </div>
      <Table aria-label="Tax per rate">
        <TableHeader>
          <TableRow>
            <TableHead>Rate</TableHead>
            <TableHead>Location</TableHead>
            <TableHead className="text-right">Taxable sales</TableHead>
            <TableHead className="text-right">Tax collected</TableHead>
            <TableHead className="text-right">Refunded</TableHead>
            <TableHead className="text-right">Net tax</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {r.rows.map((x) => (
            <TableRow key={`${x.locationId}|${x.ratePpm}`}>
              <TableCell>
                {x.name} {formatRate(x.ratePpm)}
              </TableCell>
              <TableCell>{x.locationName}</TableCell>
              <TableCell className="text-right tabular-nums">{money(x.taxableMinor)}</TableCell>
              <TableCell className="text-right tabular-nums">{money(x.collectedMinor)}</TableCell>
              <TableCell className="text-right tabular-nums">
                {money(-x.refundedMinor || 0)}
              </TableCell>
              <TableCell className="text-right tabular-nums">{money(x.netTaxMinor)}</TableCell>
            </TableRow>
          ))}
          {(r.exempt ?? []).map((x) => (
            <TableRow key={`exempt|${x.locationId}`}>
              <TableCell>Invoices without tax: customers who pay none</TableCell>
              <TableCell>{x.locationName}</TableCell>
              <TableCell className="text-right tabular-nums text-muted-foreground">
                {money(x.netMinor)}, not taxable
              </TableCell>
              <TableCell colSpan={3} />
            </TableRow>
          ))}
          <TableRow className="font-semibold">
            <TableCell />
            <TableCell>Total</TableCell>
            <TableCell className="text-right tabular-nums">{money(r.taxableMinor)}</TableCell>
            <TableCell className="text-right tabular-nums">{money(r.collectedMinor)}</TableCell>
            <TableCell className="text-right tabular-nums">
              {money(-r.refundedMinor || 0)}
            </TableCell>
            <TableCell className="text-right tabular-nums">{money(r.netTaxMinor)}</TableCell>
          </TableRow>
        </TableBody>
      </Table>
      <div>
        <StatusPill tone={r.matchesLedger ? 'success' : 'danger'}>
          {r.matchesLedger
            ? 'Agrees with the books'
            : 'Differs from the books: check the journal for 2100'}
        </StatusPill>
      </div>
      <Table aria-label="Payments recorded">
        <TableHeader>
          <TableRow>
            <TableHead>Payments recorded</TableHead>
            <TableHead>Period</TableHead>
            <TableHead className="text-right">Amount</TableHead>
            <TableHead>Paid from</TableHead>
            <TableHead>Confirmation</TableHead>
            <TableHead>By</TableHead>
            <TableHead>
              <span className="sr-only">Undo</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {r.payments.length === 0 ? (
            <TableRow>
              <TableCell colSpan={7} className="text-center text-muted-foreground">
                No payments recorded yet.
              </TableCell>
            </TableRow>
          ) : null}
          {r.payments.map((p) => (
            <TableRow key={p.id} className={undoneClass(p.undone)}>
              <TableCell>{day(p.entryDate)}</TableCell>
              <TableCell>{monthLabel(p.month)}</TableCell>
              <TableCell className="text-right tabular-nums">
                {formatMoney(p.amountMinor)}
              </TableCell>
              <TableCell>1100 Bank checking account</TableCell>
              <TableCell>{p.reference ?? '–'}</TableCell>
              <TableCell>{p.byName}</TableCell>
              <TableCell className="text-right">
                <UndoCell
                  undone={p.undone}
                  path={`/tax-payments/${p.id}`}
                  what="tax payment"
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
