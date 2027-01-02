import { invoiceTaxLabel, MAX_INVOICE_LINES, type InvoiceOptions } from '@tably/domain';
import { Button, Card, CardHeader, CardTitle, Input } from '@tably/ui';
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { lineText, NO_TAX, readInvoiceLine, type InvoiceLineText } from '../lib/invoices';
import { formatMoney } from '../lib/money';
import { usePermissions } from './bits';
import { selectClass } from './po-form';

/* The typed lines of an invoice and of a quotation: the same table, worked out the same way. */

interface Row extends InvoiceLineText {
  key: number;
}
const isBlank = (r: Row) => !r.description.trim() && !r.price.trim();

type LineOptions = Pick<InvoiceOptions, 'accounts' | 'accountId' | 'taxes' | 'taxCategoryId'>;
export type SavedLine = Parameters<typeof lineText>[0];

export function useTypedLines(
  options: LineOptions,
  saved: readonly SavedLine[] | undefined,
  noTax: boolean,
) {
  const { taxes } = options;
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
    saved?.length ? saved.map((l, key) => ({ key, ...lineText(l, options) })) : [lineLike(0)],
  );
  const [next, setNext] = useState(rows.length);
  const read = rows.map((r) => ({ r, line: readInvoiceLine(r, taxes, noTax) }));
  const good = read.flatMap(({ line }) => (line.problem === null ? [line] : []));
  return {
    count: rows.length,
    read,
    good,
    /** Every line can be worked out. */
    ready: good.length === rows.length,
    perRate: taxes.flatMap((t) => {
      const of = good.filter((l) => l.line.taxCategoryId === t.id);
      return of.length ? [{ ...t, taxMinor: of.reduce((n, l) => n + l.worked.taxMinor, 0) }] : [];
    }),
    update: (key: number, patch: Partial<Row>) =>
      setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r))),
    remove: (key: number) => setRows((rs) => rs.filter((x) => x.key !== key)),
    add: () => {
      setRows((rs) => [...rs, lineLike(next, rs.at(-1))]);
      setNext(next + 1);
    },
  };
}

export function TypedLinesCard({
  typed,
  options,
  noTax,
  about,
}: {
  typed: ReturnType<typeof useTypedLines>;
  options: LineOptions;
  noTax: boolean;
  about: string;
}) {
  return (
    <Card className="overflow-hidden">
      <CardHeader>
        <CardTitle>Lines</CardTitle>
        <p className="text-body-sm text-muted-foreground">{about}</p>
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
            {typed.read.map(({ r, line }) => {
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
                    onChange={(e) => typed.update(r.key, { [key]: e.target.value })}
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
                      onChange={(e) => typed.update(r.key, { description: e.target.value })}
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
                      onChange={(e) => typed.update(r.key, { accountId: e.target.value })}
                    >
                      {r.accountId ? null : <option value="">Choose…</option>}
                      {options.accounts.map((a) => (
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
                      onChange={(e) => typed.update(r.key, { taxId: e.target.value })}
                    >
                      {r.taxId || noTax ? null : <option value="">Choose…</option>}
                      {options.taxes.map((t) => (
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
                      disabled={typed.count === 1}
                      onClick={() => typed.remove(r.key)}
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
          disabled={typed.count >= MAX_INVOICE_LINES}
          onClick={typed.add}
        >
          <Plus aria-hidden /> Add a line
        </Button>
      </div>
    </Card>
  );
}

export function NoTaxChoice({
  customer,
  noTax,
  onChange,
}: {
  customer: { id: string; exempt: InvoiceOptions['customers'][number]['exempt'] } | undefined;
  noTax: boolean;
  onChange: (on: boolean) => void;
}) {
  const canEditCustomers = usePermissions().includes('customers:manage');
  return (
    <label className="flex items-start gap-1 text-body">
      <input
        type="checkbox"
        className="mt-0.25 size-2 accent-primary"
        checked={noTax}
        disabled={!customer?.exempt}
        onChange={(e) => onChange(e.target.checked)}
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
                  <Link to={`/customers/${customer.id}`} className="text-primary hover:underline">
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
  );
}

export const TotalLine = ({
  label,
  value,
  bad,
}: {
  label: string;
  value: string;
  bad?: boolean;
}) => (
  <div className="flex justify-between gap-2">
    <dt className="text-muted-foreground">{label}</dt>
    <dd className={bad ? 'text-danger' : undefined}>{value}</dd>
  </div>
);
