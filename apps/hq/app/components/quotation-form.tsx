import { invoiceTaxLabel, type Quotation, type QuotationOptions } from '@tably/domain';
import { Button, Card, CardContent } from '@tably/ui';
import { useState } from 'react';
import { Form, Link, useNavigation } from 'react-router';
import { formatMoney } from '../lib/money';
import { Field, FormError, PageHeader, TextField } from './bits';
import { NoTaxChoice, TotalLine, TypedLinesCard, useTypedLines } from './invoice-lines';
import { selectClass } from './po-form';

/** Design `quotation-new`: a draft, or a change of one that was sent. Nothing is posted here, nor by sending it. */
export function QuotationForm({
  id,
  options,
  quotation: q,
  start,
  error,
}: {
  /** The form's own id, so a form sent twice is one draft. */
  id: string;
  options: QuotationOptions;
  quotation?: Quotation;
  start?: { customerId: string | null; locationId: string | null };
  error: string | null;
}) {
  const saving = useNavigation().state !== 'idle';
  const { customers, venues } = options;
  const version = q?.versions[0];
  const [customerId, setCustomerId] = useState(
    q?.customer.id ?? customers.find((c) => c.id === start?.customerId)?.id ?? '',
  );
  const customer = customers.find((c) => c.id === customerId);
  const [locationId, setLocationId] = useState(
    q?.location.id ?? venues.find((v) => v.id === start?.locationId)?.id ?? venues[0]?.id ?? '',
  );
  const [title, setTitle] = useState(version?.title ?? '');
  const [note, setNote] = useState(version?.note ?? '');
  const [wantsNoTax, setNoTax] = useState(version ? version.noTax : !!customer?.exempt);
  const noTax = wantsNoTax && !!customer?.exempt;
  const typed = useTypedLines(options, version?.lines, noTax);
  const sum = (of: 'netMinor' | 'taxMinor') => typed.good.reduce((n, l) => n + l.worked[of], 0);
  const netMinor = sum('netMinor');
  const totalMinor = netMinor + sum('taxMinor');
  // For whom and where are fixed once the customer has a version of it.
  const fixed = q?.number != null;
  const ready = !!customer && !!locationId && !!title.trim() && typed.ready && totalMinor > 0;
  const payload = JSON.stringify({
    ...(q ? { revision: q.revision } : { id }),
    customerId,
    locationId,
    title,
    note,
    noTax,
    lines: typed.good.map((l) => l.line),
  });
  return (
    <Form method="post" className="grid gap-2">
      <input type="hidden" name="payload" value={payload} />
      <input type="hidden" name="businessId" value={options.businessId} />
      <PageHeader
        actions={
          <>
            <Button asChild variant="ghost">
              <Link to={q ? `/quotations/${q.id}` : '/quotations'}>Cancel</Link>
            </Button>
            <Button type="submit" variant="outline" disabled={!ready || saving}>
              {fixed ? 'Save change' : 'Save draft'}
            </Button>
            <Button type="submit" name="then" value="send" disabled={!ready || saving}>
              Send…
            </Button>
          </>
        }
      />
      <FormError message={error} />
      {fixed ? (
        <p role="status" className="rounded-md bg-info-soft px-2 py-1.5 text-body">
          {q!.number} stays as it was sent until you send this change. Then it is a new version with
          a new link, and the old link only says so.
        </p>
      ) : null}
      <Card>
        <CardContent className="grid items-start gap-2 pt-2 md:grid-cols-3">
          <Field
            label="Customer"
            htmlFor="quotation-customer"
            hint={customers.length ? undefined : 'Nobody is in the customer list yet.'}
          >
            <select
              id="quotation-customer"
              className={selectClass}
              value={customerId}
              disabled={fixed}
              onChange={(e) => {
                setCustomerId(e.target.value);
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
          <Field label="Venue" htmlFor="quotation-venue">
            <select
              id="quotation-venue"
              className={selectClass}
              value={locationId}
              disabled={fixed}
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
            id="quotation-title"
            label="What it is for"
            hint="The heading the customer sees."
            maxLength={120}
            autoComplete="off"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </CardContent>
      </Card>
      <TypedLinesCard
        typed={typed}
        options={options}
        noTax={noTax}
        about="Worked out as on an invoice."
      />
      <div className="grid items-start gap-2 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <Card>
          <CardContent className="grid gap-2 pt-2">
            <TextField
              id="quotation-note"
              label="Note on the quotation"
              maxLength={500}
              autoComplete="off"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
            <NoTaxChoice customer={customer} noTax={noTax} onChange={setNoTax} />
            <p className="text-body text-muted-foreground">
              Nothing is booked: a quotation is not a sale and not a debt. After a yes there is a
              draft invoice, and a person issues it.
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-2">
            <dl aria-label="Totals" className="grid gap-1 text-body tabular-nums">
              <TotalLine label="Before tax" value={formatMoney(netMinor)} />
              {noTax ? (
                <TotalLine label="No sales tax" value="$0.00" />
              ) : (
                typed.perRate.map((t) => (
                  <TotalLine
                    key={t.id}
                    label={invoiceTaxLabel(t)}
                    value={formatMoney(t.taxMinor)}
                  />
                ))
              )}
              <div className="flex justify-between border-t pt-1 text-title-sm font-semibold">
                <dt>Total</dt>
                <dd>{formatMoney(totalMinor)}</dd>
              </div>
            </dl>
          </CardContent>
        </Card>
      </div>
    </Form>
  );
}
