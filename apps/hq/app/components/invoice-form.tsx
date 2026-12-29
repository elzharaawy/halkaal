import {
  INVOICE_KIND_LABEL,
  INVOICE_KINDS,
  invoiceTaxLabel,
  type Invoice,
  type InvoiceKind,
  type InvoiceOptions,
  type UninvoicedBills,
} from '@tably/domain';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { useEffect, useState } from 'react';
import { Form, Link, useFetcher, useNavigation } from 'react-router';
import { countOf } from '../lib/invoices';
import { formatMoney } from '../lib/money';
import { day } from '../lib/reports';
import { Field, FormError, PageHeader, TextField } from './bits';
import { NoTaxChoice, TotalLine, TypedLinesCard, useTypedLines } from './invoice-lines';
import { selectClass } from './po-form';

/** Days a new invoice may give; the account's own are the first choice. */
const DUE_DAYS = [0, 7, 14, 30, 45, 60, 90];

/** Designs `invoice-new` and `invoice-bills`: a draft, new or changed. Nothing is posted here. */
export function InvoiceForm({
  id,
  options,
  invoice,
  start,
  error,
}: {
  /** The form's own id, so a form sent twice is one draft. */
  id: string;
  options: InvoiceOptions;
  invoice?: Invoice;
  start?: { customerId: string | null; kind: InvoiceKind; locationId: string | null };
  error: string | null;
}) {
  const saving = useNavigation().state !== 'idle';
  const { customers, venues } = options;
  const [customerId, setCustomerId] = useState(
    invoice?.customer.id ?? customers.find((c) => c.id === start?.customerId)?.id ?? '',
  );
  const customer = customers.find((c) => c.id === customerId);
  const [locationId, setLocationId] = useState(
    invoice?.location.id ??
      venues.find((v) => v.id === start?.locationId)?.id ??
      venues[0]?.id ??
      '',
  );
  const [kind, setKind] = useState<InvoiceKind>(invoice?.kind ?? start?.kind ?? 'sale');
  const [theirOrderNo, setTheirOrderNo] = useState(invoice?.theirOrderNo ?? '');
  const [dueDays, setDueDays] = useState(invoice ? invoice.dueDays : options.dueDays);
  const [note, setNote] = useState(invoice?.note ?? '');
  const [wantsNoTax, setNoTax] = useState(invoice ? invoice.noTax : !!customer?.exempt);
  const noTax = wantsNoTax && !!customer?.exempt;

  const typed = useTypedLines(options, invoice?.lines, noTax);
  const { good } = typed;

  // Bills are the customer's: read when they are asked for.
  const found = useFetcher<UninvoicedBills & { customerId: string }>();
  const { load } = found;
  useEffect(() => {
    if (kind === 'bills' && customerId) void load(`/invoices/bills?customer=${customerId}`);
  }, [kind, customerId, load]);
  const bills = found.data?.customerId === customerId ? found.data.bills : null;
  const [ticked, setTicked] = useState<readonly string[]>(
    invoice?.bills.map((b) => b.orderId) ?? [],
  );
  const chosen = (bills ?? []).filter((b) => ticked.includes(b.orderId));

  const sum = <T,>(list: readonly T[], of: (x: T) => number) => list.reduce((n, x) => n + of(x), 0);
  const parts =
    kind === 'sale'
      ? good.map((l) => ({ netMinor: l.worked.netMinor, taxMinor: l.worked.taxMinor }))
      : chosen;
  const netMinor = sum(parts, (p) => p.netMinor);
  const taxMinor = sum(parts, (p) => p.taxMinor);
  const totalMinor = netMinor + taxMinor;
  const perRate = kind === 'sale' && !noTax ? typed.perRate : [];

  const ready =
    !!customer &&
    !!locationId &&
    (kind === 'sale' ? typed.ready && totalMinor > 0 : chosen.length > 0);
  const payload = JSON.stringify({
    ...(invoice ? { version: invoice.version } : { id, kind }),
    customerId,
    locationId,
    theirOrderNo,
    dueDays,
    note,
    noTax: kind === 'sale' && noTax,
    ...(kind === 'sale'
      ? { lines: good.map((l) => l.line) }
      : { orderIds: chosen.map((b) => b.orderId) }),
  });
  const accountDays = customer ? countOf(customer.dueDays, 'day') : 'days';

  return (
    <Form method="post" className="grid gap-2">
      <input type="hidden" name="payload" value={payload} />
      <input type="hidden" name="businessId" value={options.businessId} />
      <PageHeader
        actions={
          <>
            <Button asChild variant="ghost">
              <Link to={invoice ? `/invoices/${invoice.id}` : '/invoices'}>Cancel</Link>
            </Button>
            <Button type="submit" variant="outline" disabled={!ready || saving}>
              Save draft
            </Button>
            <Button type="submit" name="then" value="issue" disabled={!ready || saving}>
              Issue…
            </Button>
          </>
        }
      />
      <FormError message={error} />
      <Card>
        <CardContent className="grid gap-2 pt-2">
          <div className="grid items-start gap-2 md:grid-cols-3">
            <Field
              label="Customer"
              htmlFor="invoice-customer"
              hint={
                customers.length
                  ? 'Only customers with a guest credit account: the invoice goes on it.'
                  : 'Nobody has a guest credit account yet. Open one on the customer’s page first.'
              }
            >
              <select
                id="invoice-customer"
                className={selectClass}
                value={customerId}
                onChange={(e) => {
                  setCustomerId(e.target.value);
                  setTicked([]);
                  setNoTax(!!customers.find((c) => c.id === e.target.value)?.exempt);
                }}
              >
                <option value="">Choose…</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Venue" htmlFor="invoice-venue">
              <select
                id="invoice-venue"
                className={selectClass}
                value={locationId}
                onChange={(e) => setLocationId(e.target.value)}
              >
                {venues.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </Field>
            <TextField
              id="invoice-their-number"
              label="Their order number (optional)"
              maxLength={60}
              autoComplete="off"
              value={theirOrderNo}
              onChange={(e) => setTheirOrderNo(e.target.value)}
            />
          </div>
          {invoice ? (
            <p className="text-body text-muted-foreground">{INVOICE_KIND_LABEL[kind]}</p>
          ) : (
            <div role="group" aria-label="What it is for" className="flex flex-wrap gap-1">
              {INVOICE_KINDS.map((k) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={k === kind}
                  onClick={() => setKind(k)}
                  className="h-4.5 rounded-full border bg-surface px-2 text-body transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary aria-pressed:border-primary aria-pressed:bg-primary-soft aria-pressed:text-primary"
                >
                  {INVOICE_KIND_LABEL[k]}
                </button>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {kind === 'sale' ? (
        <TypedLinesCard
          typed={typed}
          options={options}
          noTax={noTax}
          about="Takes no stock and prints no kitchen ticket. For food your kitchen makes, use a bill at the till and invoice that."
        />
      ) : (
        <>
          <p className="rounded-md bg-info-soft px-2 py-1.5 text-body">
            <strong className="font-medium">Posts nothing.</strong> The till already put these sales
            and their tax in the books. The invoice is a list for the customer.
          </p>
          <Card className="overflow-hidden">
            <CardHeader>
              <CardTitle>Bills on this account, not on an invoice yet</CardTitle>
              <p className="text-body-sm text-muted-foreground">Closed bills only.</p>
            </CardHeader>
            <Table aria-label="Bills to invoice">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-5">
                    <input
                      type="checkbox"
                      aria-label="All bills"
                      className="size-2 accent-primary"
                      disabled={!bills?.length}
                      checked={!!bills?.length && chosen.length === bills.length}
                      onChange={(e) =>
                        setTicked(e.target.checked ? (bills ?? []).map((b) => b.orderId) : [])
                      }
                    />
                  </TableHead>
                  <TableHead>Bill</TableHead>
                  <TableHead>Day</TableHead>
                  <TableHead>Venue</TableHead>
                  <TableHead className="text-right">Before tax</TableHead>
                  <TableHead className="text-right">Tax</TableHead>
                  <TableHead className="text-right">On the account</TableHead>
                  <TableHead>Due</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {bills?.length ? null : (
                  <TableRow>
                    <TableCell colSpan={8} className="py-4 text-center text-muted-foreground">
                      {!customerId
                        ? 'Choose a customer first.'
                        : bills
                          ? 'No closed bill of this customer is waiting for an invoice.'
                          : 'Loading…'}
                    </TableCell>
                  </TableRow>
                )}
                {(bills ?? []).map((b) => (
                  <TableRow key={b.orderId} className="tabular-nums">
                    <TableCell>
                      <input
                        type="checkbox"
                        aria-label={`Bill #${b.orderNumber}`}
                        className="size-2 accent-primary"
                        checked={ticked.includes(b.orderId)}
                        onChange={(e) =>
                          setTicked((t) =>
                            e.target.checked ? [...t, b.orderId] : t.filter((x) => x !== b.orderId),
                          )
                        }
                      />
                    </TableCell>
                    <TableCell>#{b.orderNumber}</TableCell>
                    <TableCell className="whitespace-nowrap">{day(b.day)}</TableCell>
                    <TableCell>{b.locationName}</TableCell>
                    <TableCell className="text-right">{formatMoney(b.netMinor)}</TableCell>
                    <TableCell className="text-right">{formatMoney(b.taxMinor)}</TableCell>
                    <TableCell className="text-right">{formatMoney(b.totalMinor)}</TableCell>
                    <TableCell className="whitespace-nowrap">{day(b.dueOn)}</TableCell>
                  </TableRow>
                ))}
                {chosen.length ? (
                  <TableRow className="font-semibold tabular-nums">
                    <TableCell />
                    <TableCell colSpan={3}>{countOf(chosen.length, 'bill')}</TableCell>
                    <TableCell className="text-right">{formatMoney(netMinor)}</TableCell>
                    <TableCell className="text-right">{formatMoney(taxMinor)}</TableCell>
                    <TableCell className="text-right">{formatMoney(totalMinor)}</TableCell>
                    <TableCell />
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
          </Card>
        </>
      )}

      <div className="grid items-start gap-2 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <Card>
          <CardContent className="grid gap-2 pt-2">
            <div className="grid items-start gap-2 md:grid-cols-2">
              <Field label="Due" htmlFor="invoice-due">
                <select
                  id="invoice-due"
                  className={selectClass}
                  value={dueDays === null ? '' : String(dueDays)}
                  onChange={(e) =>
                    setDueDays(e.target.value === '' ? null : Number(e.target.value))
                  }
                >
                  <option value="">{accountDays} after the invoice day (their account)</option>
                  {[...new Set([...DUE_DAYS, ...(dueDays === null ? [] : [dueDays])])]
                    .sort((a, b) => a - b)
                    .map((d) => (
                      <option key={d} value={d}>
                        {d === 0
                          ? 'On the invoice day'
                          : `${countOf(d, 'day')} after the invoice day`}
                      </option>
                    ))}
                </select>
              </Field>
              <TextField
                id="invoice-note"
                label="Note on the invoice"
                maxLength={500}
                autoComplete="off"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </div>
            {kind === 'sale' ? (
              <div className="grid gap-1">
                <NoTaxChoice customer={customer} noTax={noTax} onChange={setNoTax} />
                <p className="text-body text-muted-foreground">
                  Many states tax by the place of delivery. Tably does not work that out: ask your
                  accountant.
                </p>
              </div>
            ) : null}
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-2">
            <dl aria-label="Totals" className="grid gap-1 text-body tabular-nums">
              <TotalLine label="Before tax" value={formatMoney(netMinor)} />
              {perRate.map((t) => (
                <TotalLine key={t.id} label={invoiceTaxLabel(t)} value={formatMoney(t.taxMinor)} />
              ))}
              {kind === 'bills' ? <TotalLine label="Tax" value={formatMoney(taxMinor)} /> : null}
              {kind === 'sale' && noTax ? <TotalLine label="No sales tax" value="$0.00" /> : null}
              <div className="flex justify-between border-t pt-1 text-title-sm font-semibold">
                <dt>Total</dt>
                <dd>{formatMoney(totalMinor)}</dd>
              </div>
              {customer ? (
                <>
                  <TotalLine label="Owes now" value={formatMoney(customer.owedMinor)} />
                  {kind === 'sale' ? (
                    <LimitLine customer={customer} totalMinor={totalMinor} />
                  ) : null}
                </>
              ) : null}
            </dl>
            {customer?.onHold && kind === 'sale' ? (
              <p className="mt-1 rounded-md bg-warning-soft px-1.5 py-1 text-body-sm text-warning">
                The account is on hold.
              </p>
            ) : null}
          </CardContent>
        </Card>
      </div>
    </Form>
  );
}

function LimitLine({
  customer: c,
  totalMinor,
}: {
  customer: InvoiceOptions['customers'][number];
  totalMinor: number;
}) {
  const left = c.limitMinor - c.owedMinor - totalMinor;
  const limit = formatMoney(c.limitMinor);
  return left < 0 ? (
    <TotalLine label={`Over the ${limit} limit`} value={formatMoney(-left)} bad />
  ) : (
    <TotalLine label={`Left of the ${limit} limit after it`} value={formatMoney(left)} />
  );
}
