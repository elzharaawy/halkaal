import {
  INVOICE_KIND_LABEL,
  INVOICE_KINDS,
  invoiceTaxLabel,
  MAX_INVOICE_LINES,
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
  Input,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Form, Link, useFetcher, useNavigation } from 'react-router';
import { countOf, lineText, NO_TAX, readInvoiceLine, type InvoiceLineText } from '../lib/invoices';
import { formatMoney } from '../lib/money';
import { day } from '../lib/reports';
import { Field, FormError, PageHeader, TextField, usePermissions } from './bits';
import { selectClass } from './po-form';

interface Row extends InvoiceLineText {
  key: number;
}
const isBlank = (r: Row) => !r.description.trim() && !r.price.trim();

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
  const canEditCustomers = usePermissions().includes('customers:manage');
  const { customers, venues, accounts, taxes } = options;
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

  const lineLike = (key: number, last?: Row): Row => ({
    key,
    description: '',
    accountId: last?.accountId ?? options.accountId ?? '',
    qty: '1',
    price: '',
    discount: '',
    taxId: last?.taxId ?? options.taxCategoryId ?? (taxes.length === 0 ? NO_TAX : ''),
  });
  const [rows, setRows] = useState<Row[]>(() =>
    invoice?.lines.length
      ? invoice.lines.map((l, key) => ({ key, ...lineText(l, options) }))
      : [lineLike(0)],
  );
  const [next, setNext] = useState(rows.length);
  const update = (key: number, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const read = rows.map((r) => ({ r, line: readInvoiceLine(r, taxes, noTax) }));
  const good = read.flatMap(({ line }) => (line.problem === null ? [line] : []));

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
  const perRate =
    kind === 'sale' && !noTax
      ? taxes.flatMap((t) => {
          const of = good.filter((l) => l.line.taxCategoryId === t.id);
          return of.length ? [{ ...t, taxMinor: sum(of, (l) => l.worked.taxMinor) }] : [];
        })
      : [];

  const ready =
    !!customer &&
    !!locationId &&
    (kind === 'sale' ? good.length === rows.length && totalMinor > 0 : chosen.length > 0);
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
        <Card className="overflow-hidden">
          <CardHeader>
            <CardTitle>Lines</CardTitle>
            <p className="text-body-sm text-muted-foreground">
              Takes no stock and prints no kitchen ticket. For food your kitchen makes, use a bill
              at the till and invoice that.
            </p>
          </CardHeader>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[60rem] text-body">
              <thead className="border-y bg-muted text-left text-body-sm text-muted-foreground">
                <tr>
                  <th className="px-2 py-1">What</th>
                  <th className="w-20 px-1 py-1">Account</th>
                  <th className="w-11 px-1 py-1 text-right">Quantity</th>
                  <th className="w-13 px-1 py-1 text-right">Price</th>
                  <th className="w-12 px-1 py-1 text-right">Discount</th>
                  <th className="w-18 px-1 py-1">Tax</th>
                  <th className="w-14 px-1 py-1 text-right">Total</th>
                  <th className="w-5" />
                </tr>
              </thead>
              <tbody>
                {read.map(({ r, line }) => {
                  const cell = (
                    label: string,
                    key: 'qty' | 'price' | 'discount',
                    placeholder?: string,
                  ) => (
                    <td className="px-1 py-1">
                      <Input
                        aria-label={label}
                        inputMode={key === 'discount' ? 'text' : 'decimal'}
                        className="text-right"
                        placeholder={placeholder}
                        value={r[key]}
                        onChange={(e) => update(r.key, { [key]: e.target.value })}
                      />
                    </td>
                  );
                  return (
                    <tr key={r.key} className="border-t align-top first:border-t-0">
                      <td className="px-2 py-1">
                        <Input
                          aria-label="What"
                          maxLength={200}
                          value={r.description}
                          onChange={(e) => update(r.key, { description: e.target.value })}
                        />
                        {line.problem && !isBlank(r) ? (
                          <p className="pt-0.5 text-body-sm text-danger">{line.problem}</p>
                        ) : null}
                      </td>
                      <td className="px-1 py-1">
                        <select
                          aria-label="Account"
                          className={selectClass}
                          value={r.accountId}
                          onChange={(e) => update(r.key, { accountId: e.target.value })}
                        >
                          {r.accountId ? null : <option value="">Choose…</option>}
                          {accounts.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.code} {a.name}
                            </option>
                          ))}
                        </select>
                      </td>
                      {cell('Quantity', 'qty')}
                      {cell('Price', 'price', '0.00')}
                      {cell('Discount', 'discount', '% or $')}
                      <td className="px-1 py-1">
                        <select
                          aria-label="Tax"
                          className={selectClass}
                          disabled={noTax}
                          value={noTax ? NO_TAX : r.taxId}
                          onChange={(e) => update(r.key, { taxId: e.target.value })}
                        >
                          {r.taxId || noTax ? null : <option value="">Choose…</option>}
                          {taxes.map((t) => (
                            <option key={t.id} value={t.id}>
                              {invoiceTaxLabel(t)}
                            </option>
                          ))}
                          <option value={NO_TAX}>No tax</option>
                        </select>
                      </td>
                      <td className="px-1 py-2 text-right font-semibold tabular-nums">
                        {line.problem === null ? formatMoney(line.worked.totalMinor) : '–'}
                      </td>
                      <td className="px-1 py-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label="Remove line"
                          disabled={rows.length === 1}
                          onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
                        >
                          <Trash2 aria-hidden />
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="border-t p-2">
            <Button
              type="button"
              variant="outline"
              disabled={rows.length >= MAX_INVOICE_LINES}
              onClick={() => {
                setRows((rs) => [...rs, lineLike(next, rs.at(-1))]);
                setNext(next + 1);
              }}
            >
              <Plus aria-hidden /> Add a line
            </Button>
          </div>
        </Card>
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
                <label className="flex items-start gap-1 text-body">
                  <input
                    type="checkbox"
                    className="mt-0.25 size-2 accent-primary"
                    checked={noTax}
                    disabled={!customer?.exempt}
                    onChange={(e) => setNoTax(e.target.checked)}
                  />
                  <span>
                    This customer pays no sales tax
                    {customer ? (
                      <span className="block text-body-sm text-muted-foreground">
                        {customer.exempt ? (
                          `${customer.exempt.reason}, certificate ${customer.exempt.certificate}`
                        ) : (
                          <>
                            Only with the reason and certificate number on{' '}
                            {canEditCustomers ? (
                              <Link
                                to={`/customers/${customer.id}`}
                                className="text-primary hover:underline"
                              >
                                their page
                              </Link>
                            ) : (
                              'their page'
                            )}
                            .
                          </>
                        )}
                      </span>
                    ) : null}
                  </span>
                </label>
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
              <Line label="Before tax" value={formatMoney(netMinor)} />
              {perRate.map((t) => (
                <Line key={t.id} label={invoiceTaxLabel(t)} value={formatMoney(t.taxMinor)} />
              ))}
              {kind === 'bills' ? <Line label="Tax" value={formatMoney(taxMinor)} /> : null}
              {kind === 'sale' && noTax ? <Line label="No sales tax" value="$0.00" /> : null}
              <div className="flex justify-between border-t pt-1 text-title-sm font-semibold">
                <dt>Total</dt>
                <dd>{formatMoney(totalMinor)}</dd>
              </div>
              {customer ? (
                <>
                  <Line label="Owes now" value={formatMoney(customer.owedMinor)} />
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

const Line = ({ label, value, bad }: { label: string; value: string; bad?: boolean }) => (
  <div className="flex justify-between gap-2">
    <dt className="text-muted-foreground">{label}</dt>
    <dd className={bad ? 'text-danger' : undefined}>{value}</dd>
  </div>
);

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
    <Line label={`Over the ${limit} limit`} value={formatMoney(-left)} bad />
  ) : (
    <Line label={`Left of the ${limit} limit after it`} value={formatMoney(left)} />
  );
}
