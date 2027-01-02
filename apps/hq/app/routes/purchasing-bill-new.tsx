import {
  addDays,
  billTotals,
  expenseBillInputSchema,
  MAX_BILL_LINES,
  MAX_TAX_ADJUST_MINOR,
  newId,
  type BillAccounts,
  type SupplierBill,
} from '@tably/domain';
import { Button, Input, cn } from '@tably/ui';
import { AlertTriangle, Check, Info, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Form, Link, redirect, useNavigation } from 'react-router';
import { Field, FormError, PageHeader, PurchasingTabs } from '../components/bits';
import { selectClass } from '../components/po-form';
import { api, apiOrThrow } from '../lib/api.server';
import { clockOf } from '../lib/clock';
import { loadInventoryContext } from '../lib/inventory.server';
import { formatMoney, parseMajor, toMajor } from '../lib/money';
import { readBillLine, shortDate, type BillLineText } from '../lib/purchasing';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/purchasing-bill-new';

export const meta: Route.MetaFunction = () => [{ title: 'New bill · Tably HQ' }];

export const handle: PageHandle = { section: 'Purchasing · Bills', title: 'New bill' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const data = await loadInventoryContext(request, context);
  const { accounts } = await apiOrThrow<BillAccounts>(
    context,
    `/locations/${data.locationId}/bill-accounts`,
  );
  return {
    /** The bill's own id, so a form sent twice is one bill. */
    formId: newId(),
    locationId: data.locationId,
    locationName: data.locationName,
    today: clockOf(data.timezone).isoDay(Date.now()),
    accounts,
    suppliers: data.suppliers.filter((s) => s.isActive),
  };
}

export async function action({ request, context }: Route.ActionArgs) {
  const form = await request.formData();
  let typed: unknown;
  try {
    typed = JSON.parse(String(form.get('payload') ?? ''));
  } catch {
    return { error: 'Something went wrong. Reload the page and try again.' };
  }
  const read = expenseBillInputSchema.safeParse(typed);
  if (!read.success) return { error: read.error.issues[0]?.message ?? 'Check the bill' };
  // The location the form was opened for, also when another tab has switched since.
  const result = await api<SupplierBill>(
    context,
    `/locations/${encodeURIComponent(String(form.get('locationId') ?? ''))}/supplier-bills`,
    { method: 'POST', body: read.data },
  );
  if (!result.ok) return { error: result.error?.message ?? 'Something went wrong' };
  return redirect(`/purchasing/bills/${result.data.id}`);
}

interface Row extends BillLineText {
  key: number;
}
const isBlank = (r: Row) => !r.description.trim() && !r.price.trim();

export default function NewBill({ loaderData, actionData }: Route.ComponentProps) {
  const { locationId, locationName, accounts, suppliers, today } = loaderData;
  const expenses = accounts.filter((a) => !a.equipment);
  const equipment = accounts.filter((a) => a.equipment);
  const [id] = useState(loaderData.formId);
  const saving = useNavigation().state !== 'idle';
  const [supplierId, setSupplierId] = useState(
    (suppliers.find((s) => s.expenseOnly) ?? suppliers[0])?.id ?? '',
  );
  const [billDate, setBillDate] = useState(today);
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [invoiceTotal, setInvoiceTotal] = useState('');
  const lineLike = (key: number, last?: Row): Row => ({
    key,
    description: '',
    // the next line is often for the same account and at the same rate
    accountId: last?.accountId ?? expenses[0]?.id ?? '',
    qty: '1',
    price: '',
    discount: '',
    rate: last?.rate ?? '',
    tax: null,
  });
  const [rows, setRows] = useState<Row[]>([lineLike(0)]);
  const [next, setNext] = useState(1);
  const update = (key: number, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const supplier = suppliers.find((s) => s.id === supplierId);
  const read = rows.map((r) => ({ r, line: readBillLine(r) }));
  const good = read.flatMap(({ line }) => (line.problem === null ? [line.line] : []));
  const totals = billTotals(good);
  const invoiceMinor = parseMajor(invoiceTotal);
  const difference = invoiceMinor === null ? null : totals.totalMinor - invoiceMinor;
  const ready =
    supplier !== undefined &&
    billDate !== '' &&
    good.length === rows.length &&
    rows.every((r) => r.description.trim() && r.accountId) &&
    totals.totalMinor > 0 &&
    difference === 0;
  const payload = JSON.stringify({
    id,
    supplierId,
    invoiceNumber: invoiceNumber.trim() || null,
    billDate,
    invoiceTotalMinor: invoiceMinor ?? undefined,
    lines: good,
  });

  return (
    <>
      <PageHeader description={`A supplier's invoice for ${locationName}, line by line.`} />
      <PurchasingTabs />
      <Form method="post" className="grid gap-2">
        <input type="hidden" name="payload" value={payload} />
        <input type="hidden" name="locationId" value={locationId} />
        <div className="grid grid-cols-1 items-start gap-2 rounded-lg border bg-surface p-2 md:grid-cols-4">
          <Field label="Supplier" htmlFor="bill-supplier">
            <select
              id="bill-supplier"
              className={selectClass}
              value={supplierId}
              onChange={(e) => setSupplierId(e.target.value)}
            >
              {suppliers.length === 0 ? <option value="">Add a supplier first</option> : null}
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Invoice number" htmlFor="bill-invoice">
            <Input
              id="bill-invoice"
              maxLength={60}
              value={invoiceNumber}
              onChange={(e) => setInvoiceNumber(e.target.value)}
            />
          </Field>
          <div className="grid content-start gap-0.5">
            <Field label="Bill date" htmlFor="bill-date">
              <Input
                id="bill-date"
                type="date"
                required
                value={billDate}
                onChange={(e) => setBillDate(e.target.value)}
              />
            </Field>
            {supplier && billDate ? (
              <p className="text-body-sm text-muted-foreground">
                Due {shortDate(addDays(billDate, supplier.paymentTermsDays), false)} (
                {supplier.paymentTermsDays} days)
              </p>
            ) : null}
          </div>
          <div className="grid content-start gap-0.5">
            <Field label="Total on the invoice" htmlFor="bill-total">
              <Input
                id="bill-total"
                inputMode="decimal"
                placeholder="0.00"
                value={invoiceTotal}
                onChange={(e) => setInvoiceTotal(e.target.value)}
              />
            </Field>
            <p className="text-body-sm text-muted-foreground">As the supplier printed it</p>
          </div>
        </div>

        <div className="overflow-x-auto rounded-lg border bg-surface">
          <table className="w-full min-w-[64rem] text-body">
            <thead className="bg-muted text-left text-body-sm text-muted-foreground">
              <tr>
                <th className="px-2 py-1">Description</th>
                <th className="px-1 py-1">Account</th>
                <th className="w-10 px-1 py-1 text-right">Qty</th>
                <th className="w-13 px-1 py-1 text-right">Unit price</th>
                <th className="w-12 px-1 py-1 text-right">Discount</th>
                <th className="w-11 px-1 py-1 text-right">Tax %</th>
                <th className="w-12 px-1 py-1 text-right">Tax</th>
                <th className="w-13 px-1 py-1 text-right">Total</th>
                <th className="w-5" />
              </tr>
            </thead>
            <tbody>
              {read.map(({ r, line }) => {
                const cell = (
                  label: string,
                  value: string,
                  change: (value: string) => Partial<Row>,
                  placeholder?: string,
                ) => (
                  <td className="px-1 py-1">
                    <Input
                      aria-label={label}
                      inputMode="decimal"
                      className="text-right"
                      placeholder={placeholder}
                      value={value}
                      onChange={(e) => update(r.key, change(e.target.value))}
                    />
                  </td>
                );
                return (
                  <tr key={r.key} className="border-t align-top">
                    <td className="px-2 py-1">
                      <Input
                        aria-label="Description"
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
                        {(
                          [
                            ['Expenses', expenses],
                            ['Equipment', equipment],
                          ] as const
                        ).map(([label, list]) =>
                          list.length ? (
                            <optgroup key={label} label={label}>
                              {list.map((a) => (
                                <option key={a.id} value={a.id}>
                                  {a.code} {a.name}
                                </option>
                              ))}
                            </optgroup>
                          ) : null,
                        )}
                      </select>
                      {equipment.some((a) => a.id === r.accountId) ? (
                        <p className="pt-0.5 text-body-sm text-muted-foreground">
                          Add it to the fixed assets once the bill is saved.
                        </p>
                      ) : null}
                    </td>
                    {/* A tax typed over goes when what it was worked out from changes. */}
                    {cell('Quantity', r.qty, (qty) => ({ qty, tax: null }))}
                    {cell('Unit price', r.price, (price) => ({ price, tax: null }), '0.00')}
                    {cell(
                      'Discount',
                      r.discount,
                      (discount) => ({ discount, tax: null }),
                      '% or $',
                    )}
                    {cell('Tax %', r.rate, (rate) => ({ rate, tax: null }), '0')}
                    {cell(
                      'Tax',
                      r.tax ?? (line.problem === null ? toMajor(line.worked.taxMinor) : ''),
                      (tax) => ({ tax }),
                      '0.00',
                    )}
                    <td className="px-1 py-2 text-right font-semibold tabular-nums">
                      {line.problem === null ? formatMoney(line.worked.totalMinor) : '—'}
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
          <div className="flex flex-wrap items-center justify-between gap-2 border-t p-2">
            <Button
              type="button"
              variant="outline"
              disabled={rows.length >= MAX_BILL_LINES}
              onClick={() => {
                setRows((rs) => [...rs, lineLike(next, rs.at(-1))]);
                setNext(next + 1);
              }}
            >
              <Plus aria-hidden /> Add a line
            </Button>
            <p className="text-body-sm text-muted-foreground">
              Tax is worked out for you. Change it by up to {MAX_TAX_ADJUST_MINOR} cents when the
              invoice rounds another way.
            </p>
          </div>
        </div>

        <div className="grid items-start gap-2 lg:grid-cols-[1fr_22rem]">
          <div className="flex gap-1.5 rounded-lg bg-info-soft p-2 text-body">
            <Info className="mt-0.5 size-2.5 shrink-0 text-info" aria-hidden />
            <p>
              <strong>For things that are not stock.</strong> Goods you keep in stock come in by
              receiving a purchase order, which makes their bill. Tax is part of the cost and goes
              to each line&rsquo;s account. A saved bill cannot be changed: a mistake is corrected
              with a credit note.
            </p>
          </div>
          <dl
            aria-label="Totals"
            className="grid gap-1 rounded-lg border bg-surface p-2 text-body tabular-nums"
          >
            {(
              [
                ['Before discount', totals.grossMinor],
                ['Discount', 0 - totals.discountMinor],
                ['Tax', totals.taxMinor],
              ] as const
            ).map(([label, minor]) => (
              <div key={label} className="flex justify-between">
                <dt className="text-muted-foreground">{label}</dt>
                <dd>{formatMoney(minor)}</dd>
              </div>
            ))}
            <div className="flex justify-between border-t pt-1 text-body-lg font-semibold">
              <dt>Bill total</dt>
              <dd>{formatMoney(totals.totalMinor)}</dd>
            </div>
            {difference === null ? (
              <p className="text-muted-foreground">Type the total on the invoice to compare.</p>
            ) : (
              <div
                className={cn(
                  'flex justify-between',
                  difference === 0 ? 'text-success' : 'text-danger',
                )}
              >
                <dt className="flex items-center gap-1">
                  {difference === 0 ? (
                    <>
                      <Check className="size-2" aria-hidden /> Matches the invoice
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="size-2" aria-hidden />{' '}
                      {difference > 0 ? 'More than the invoice' : 'Less than the invoice'}
                    </>
                  )}
                </dt>
                <dd>{formatMoney(Math.abs(difference))} difference</dd>
              </div>
            )}
          </dl>
        </div>
        <FormError message={actionData?.error ?? null} />
        <div className="flex justify-end gap-1">
          <Button asChild variant="outline">
            <Link to="/purchasing/bills">Cancel</Link>
          </Button>
          <Button type="submit" disabled={!ready || saving}>
            {saving
              ? 'Saving…'
              : ready
                ? `Save bill for ${formatMoney(totals.totalMinor)}`
                : 'Save bill'}
          </Button>
        </div>
      </Form>
    </>
  );
}
