import {
  CREDIT_PAYMENT_LABEL,
  INVOICE_STATE_LABEL,
  invoiceTaxLabel,
  type CreditPaymentMethod,
  type Invoice,
} from '@tably/domain';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  StatTile,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { useCallback, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { PageHeader, usePermissions } from '../components/bits';
import {
  CreditNoteDialog,
  DiscardDialog,
  IssueDialog,
  SendDialog,
  WithdrawDialog,
} from '../components/invoices';
import { useClockOf } from '../components/location-clock';
import { OrderLink } from '../components/order-panel';
import { useQueryLink } from '../components/sales-report-bar';
import { apiOrThrow } from '../lib/api.server';
import { countOf, INVOICE_TONE, stateText } from '../lib/invoices';
import { invoiceAction } from '../lib/invoices.server';
import { formatMoney } from '../lib/money';
import { rateText, unitsText } from '../lib/purchasing';
import { day } from '../lib/reports';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/invoice';

const titleOf = (i: Invoice) => i.number ?? `Draft for ${i.customer.name}`;

export const meta: Route.MetaFunction = ({ loaderData }) => [
  { title: `${loaderData ? titleOf(loaderData.invoice) : 'Invoice'} · Tably HQ` },
];
export const handle: PageHandle = {
  section: 'Customers · Invoices',
  title: 'Invoice',
  titleFrom: (d) => {
    const i = (d as { invoice?: Invoice } | undefined)?.invoice;
    return i ? titleOf(i) : null;
  },
};

export async function loader({ params, context }: Route.LoaderArgs) {
  return { invoice: await apiOrThrow<Invoice>(context, `/invoices/${params.id}`) };
}
export async function action({ request, context, params }: Route.ActionArgs) {
  return invoiceAction(request, context, params.id);
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-2 text-body">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-right tabular-nums">{children}</dd>
    </div>
  );
}

function Entry({ entry }: { entry: Invoice['entry'] }) {
  return entry ? (
    <Link to={`/finance/journal/${entry.id}`} className="text-primary hover:underline">
      {entry.ref}
    </Link>
  ) : (
    <span className="text-muted-foreground">–</span>
  );
}

const paidText = (method: string | null) =>
  method === null
    ? 'Written off'
    : (CREDIT_PAYMENT_LABEL[method as CreditPaymentMethod] ?? 'Payment').replace(
        ', into the open drawer',
        '',
      );

function Lines({ invoice: i }: { invoice: Invoice }) {
  return (
    <Card className="overflow-hidden">
      <CardHeader>
        <CardTitle>Lines</CardTitle>
      </CardHeader>
      <Table aria-label="Lines">
        <TableHeader>
          <TableRow>
            <TableHead>What</TableHead>
            <TableHead className="text-right">Quantity</TableHead>
            <TableHead className="text-right">Price</TableHead>
            <TableHead className="text-right">Tax</TableHead>
            <TableHead className="text-right">Total</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {i.lines.map((l) => (
            <TableRow key={l.id} className="tabular-nums">
              <TableCell>
                {l.description}
                <span className="block text-body-sm text-muted-foreground">
                  {[
                    l.accountName,
                    l.discountMinor
                      ? `Discount ${formatMoney(l.discountMinor)}${l.discountPpm === null ? '' : ` (${rateText(l.discountPpm)}%)`}`
                      : null,
                    l.creditedQtyMilli ? `${unitsText(l.creditedQtyMilli)} given back` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </TableCell>
              <TableCell className="text-right">{unitsText(l.qtyMilli)}</TableCell>
              <TableCell className="text-right">{formatMoney(l.unitPriceMinor)}</TableCell>
              <TableCell className="text-right">{formatMoney(l.taxMinor)}</TableCell>
              <TableCell className="text-right">{formatMoney(l.totalMinor)}</TableCell>
            </TableRow>
          ))}
          <TableRow className="font-semibold tabular-nums">
            <TableCell colSpan={3}>Total</TableCell>
            <TableCell className="text-right">{formatMoney(i.taxMinor)}</TableCell>
            <TableCell className="text-right">{formatMoney(i.totalMinor)}</TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </Card>
  );
}

function Bills({ invoice: i }: { invoice: Invoice }) {
  return (
    <Card className="overflow-hidden">
      <CardHeader>
        <CardTitle>Bills</CardTitle>
        <p className="text-body-sm text-muted-foreground">
          The till put these sales and their tax in the books. This invoice posts nothing.
        </p>
      </CardHeader>
      <Table aria-label="Bills">
        <TableHeader>
          <TableRow>
            <TableHead>Bill</TableHead>
            <TableHead>Day</TableHead>
            <TableHead>Venue</TableHead>
            <TableHead className="text-right">Tax</TableHead>
            <TableHead className="text-right">On the account</TableHead>
            <TableHead>Due</TableHead>
            <TableHead className="text-right">Left to pay</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {i.bills.map((b) => (
            <TableRow key={b.orderId} className="tabular-nums">
              <TableCell>
                <OrderLink id={b.orderId}>#{b.orderNumber}</OrderLink>
              </TableCell>
              <TableCell className="whitespace-nowrap">{day(b.day)}</TableCell>
              <TableCell>{b.locationName}</TableCell>
              <TableCell className="text-right">{formatMoney(b.taxMinor)}</TableCell>
              <TableCell className="text-right">{formatMoney(b.totalMinor)}</TableCell>
              <TableCell className="whitespace-nowrap">{day(b.dueOn)}</TableCell>
              <TableCell className="text-right">{formatMoney(b.leftMinor)}</TableCell>
            </TableRow>
          ))}
          <TableRow className="font-semibold tabular-nums">
            <TableCell colSpan={3}>Total</TableCell>
            <TableCell className="text-right">{formatMoney(i.taxMinor)}</TableCell>
            <TableCell className="text-right">{formatMoney(i.totalMinor)}</TableCell>
            <TableCell />
            <TableCell className="text-right">
              {formatMoney(i.bills.reduce((n, b) => n + b.leftMinor, 0))}
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </Card>
  );
}

/** Newest first, the invoice itself last. */
function History({ invoice: i }: { invoice: Invoice }) {
  const rows = [
    ...i.creditNotes.map((n) => ({
      key: n.id,
      day: n.day,
      what: (
        <a href={`/invoices/${i.id}/pdf?note=${n.id}`} className="text-primary hover:underline">
          {n.number}
        </a>
      ),
      detail: `${n.reason}: ${n.lines.map((l) => `${unitsText(l.qtyMilli)} × ${l.description}`).join(', ')}`,
      by: n.byName,
      entry: n.entry,
      minor: 0 - n.totalMinor,
    })),
    ...i.payments.map((p, n) => ({
      key: `payment-${n}`,
      day: p.day,
      what: paidText(p.method),
      detail: null,
      by: p.byName,
      entry: null,
      minor: 0 - p.amountMinor,
    })),
  ].sort((a, b) => b.day.localeCompare(a.day));
  return (
    <Card className="overflow-hidden">
      <CardHeader>
        <CardTitle>Credit notes and payments</CardTitle>
        <p className="text-body-sm text-muted-foreground">
          Payments of this customer go to the oldest due first.
        </p>
      </CardHeader>
      <Table aria-label="Credit notes and payments">
        <TableHeader>
          <TableRow>
            <TableHead>Day</TableHead>
            <TableHead>What</TableHead>
            <TableHead>By</TableHead>
            <TableHead>Entry</TableHead>
            <TableHead className="text-right">Amount</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.key} className="tabular-nums">
              <TableCell className="whitespace-nowrap">{day(r.day)}</TableCell>
              <TableCell>
                {r.what}
                {r.detail ? (
                  <span className="block text-body-sm text-muted-foreground">{r.detail}</span>
                ) : null}
              </TableCell>
              <TableCell>{r.by}</TableCell>
              <TableCell>
                <Entry entry={r.entry} />
              </TableCell>
              <TableCell className="text-right">{formatMoney(r.minor)}</TableCell>
            </TableRow>
          ))}
          <TableRow className="tabular-nums">
            <TableCell className="whitespace-nowrap">{i.day ? day(i.day) : '–'}</TableCell>
            <TableCell>
              Issued
              <span className="block text-body-sm text-muted-foreground">{i.number}</span>
            </TableCell>
            <TableCell>{i.issued?.byName}</TableCell>
            <TableCell>
              <Entry entry={i.entry} />
            </TableCell>
            <TableCell className="text-right">{formatMoney(i.totalMinor)}</TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </Card>
  );
}

const MAIL = {
  sent: { label: 'Sent', tone: 'success' },
  failed: { label: 'Not sent', tone: 'danger' },
  sending: { label: 'Sending', tone: 'info' },
} as const;

export default function InvoicePage({ loaderData }: Route.ComponentProps) {
  const { invoice: i } = loaderData;
  const clock = useClockOf()(i.location.id);
  const permissions = usePermissions();
  const manages = permissions.includes('invoices:manage');
  const [params] = useSearchParams();
  const link = useQueryLink();
  const navigate = useNavigate();
  const closeTo = link({ issue: null });
  const close = useCallback(
    () => void navigate(closeTo, { replace: true, preventScrollReset: true }),
    [navigate, closeTo],
  );
  const draft = i.status === 'draft';
  const paper = i.status === 'issued' || i.status === 'withdrawn';
  const lastMail = i.mails.find((m) => m.status === 'sent');
  const customer = i.printed?.customer;
  const leftToGive = i.creditedMinor < i.totalMinor;
  return (
    <div className="grid gap-3">
      <PageHeader
        actions={
          <>
            {draft && manages ? (
              <>
                <DiscardDialog />
                <Button asChild variant="outline">
                  <Link to={`/invoices/${i.id}/edit`}>Change</Link>
                </Button>
                <Button asChild>
                  <Link to={link({ issue: '1' })} preventScrollReset>
                    Issue…
                  </Link>
                </Button>
              </>
            ) : null}
            {paper ? (
              <Button asChild variant="outline">
                <a href={`/invoices/${i.id}/pdf`} download>
                  Download PDF
                </a>
              </Button>
            ) : null}
            {i.status === 'issued' ? (
              <>
                {i.kind === 'sale' && leftToGive && permissions.includes('invoices:credit') ? (
                  <CreditNoteDialog invoice={i} />
                ) : null}
                {i.kind === 'bills' && manages ? <WithdrawDialog invoice={i} /> : null}
                {manages && i.customer.id ? <SendDialog invoice={i} /> : null}
              </>
            ) : null}
          </>
        }
      />
      {i.closed ? (
        <p role="status" className="rounded-md bg-warning-soft px-2 py-1.5 text-body text-warning">
          {i.status === 'withdrawn' ? 'Withdrawn' : 'Thrown away'} by {i.closed.byName},{' '}
          {clock.dateTime(i.closed.at)}
          {i.closed.reason ? `: ${i.closed.reason}` : '.'}
        </p>
      ) : null}
      {draft ? (
        <p role="status" className="rounded-md bg-info-soft px-2 py-1.5 text-body">
          <strong className="font-medium">A draft.</strong> It has no number yet and is not in the
          books. Last saved by {i.updatedByName}.
        </p>
      ) : null}
      {draft && i.changedRates.length ? (
        <p role="alert" className="rounded-md bg-warning-soft px-2 py-1.5 text-body text-warning">
          {i.changedRates.join(', ')} changed since these lines were saved. They keep the rate they
          have; “Change” and save it to use today’s.
        </p>
      ) : null}
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Total"
          value={formatMoney(i.totalMinor)}
          detail={i.exempt ? 'No sales tax' : `${formatMoney(i.taxMinor)} of it tax`}
        />
        <StatTile
          label="Credit notes"
          value={formatMoney(0 - i.creditedMinor || 0)}
          detail={i.kind === 'bills' ? 'Refund a bill at the till' : String(i.creditNotes.length)}
        />
        <StatTile
          label="Still owed"
          value={
            i.leftMinor === null
              ? '–'
              : i.kind === 'bills'
                ? 'On the bills'
                : formatMoney(i.leftMinor)
          }
        >
          <div className="flex items-center gap-1 text-body-sm text-muted-foreground">
            {i.dueOn ? `Due ${day(i.dueOn)}` : null}
            <StatusPill tone={INVOICE_TONE[i.state]}>
              {stateText(i, INVOICE_STATE_LABEL[i.state])}
            </StatusPill>
          </div>
        </StatTile>
        <StatTile
          label="Sent"
          value={lastMail ? clock.day(lastMail.at) : 'Not yet'}
          detail={lastMail ? `By ${lastMail.byName}` : 'By e-mail from here'}
        />
      </div>
      <div className="grid items-start gap-2 lg:grid-cols-[minmax(0,1fr)_348px]">
        <div className="grid gap-2">
          {i.kind === 'sale' ? <Lines invoice={i} /> : <Bills invoice={i} />}
          {i.kind === 'sale' && i.status === 'issued' ? <History invoice={i} /> : null}
        </div>
        <div className="grid gap-2">
          <Card>
            <CardHeader>
              <CardTitle>
                {i.customer.id && permissions.includes('customers:manage') ? (
                  <Link
                    to={`/customers/${i.customer.id}?tab=credit`}
                    className="text-primary hover:underline"
                  >
                    {customer?.name ?? i.customer.name}
                  </Link>
                ) : (
                  (customer?.name ?? i.customer.name)
                )}
              </CardTitle>
            </CardHeader>
            <CardContent className="grid gap-1.5">
              {customer ? (
                <>
                  <p className="whitespace-pre-line text-body">
                    {customer.address ?? 'No address on it'}
                  </p>
                  <p className="text-body text-muted-foreground">
                    As it was on {i.issued ? clock.day(i.issued.at) : 'the invoice day'}. A new
                    address changes no issued invoice.
                  </p>
                </>
              ) : null}
              <dl className="grid gap-1">
                <Fact label="Venue">{i.location.name}</Fact>
                {i.quotation ? (
                  <Fact label="Quotation">
                    {permissions.includes('quotations:manage') ? (
                      <Link
                        to={`/quotations/${i.quotation.id}`}
                        className="text-primary hover:underline"
                      >
                        {i.quotation.number}
                      </Link>
                    ) : (
                      i.quotation.number
                    )}
                  </Fact>
                ) : null}
                {i.theirOrderNo ? <Fact label="Their order number">{i.theirOrderNo}</Fact> : null}
                {customer?.taxNumber ? (
                  <Fact label="Their tax number">{customer.taxNumber}</Fact>
                ) : null}
                {i.taxes
                  .filter((t) => t.taxMinor !== 0)
                  .map((t) => (
                    <Fact key={`${t.name}-${t.ratePpm}`} label={invoiceTaxLabel(t)}>
                      {formatMoney(t.taxMinor)}
                    </Fact>
                  ))}
                {i.exempt ? (
                  <Fact label="No sales tax">
                    {i.exempt.reason}, {i.exempt.certificate}
                  </Fact>
                ) : null}
                <Fact label={i.issued ? 'Issued' : 'Made'}>
                  {(i.issued ?? i.createdBy).byName}, {clock.dayTime((i.issued ?? i.createdBy).at)}
                </Fact>
              </dl>
              {i.note ? (
                <div className="border-t pt-1">
                  <h3 className="text-body-sm text-muted-foreground">Note on the invoice</h3>
                  <p className="whitespace-pre-line text-body">{i.note}</p>
                </div>
              ) : null}
            </CardContent>
          </Card>
          {paper ? (
            <Card>
              <CardHeader>
                <CardTitle>E-mails</CardTitle>
              </CardHeader>
              <CardContent className="grid gap-1.5">
                {i.mails.length === 0 ? (
                  <p className="text-body text-muted-foreground">None sent from here.</p>
                ) : null}
                {i.mails.map((m) => (
                  <div key={m.id} className="flex items-center justify-between gap-2">
                    <p className="min-w-0 break-words text-body">
                      {m.to ?? 'Address removed'}
                      <span className="block text-muted-foreground">
                        {[m.creditNote, clock.dayTime(m.at), m.byName].filter(Boolean).join(' · ')}
                      </span>
                    </p>
                    <StatusPill tone={MAIL[m.status].tone}>{MAIL[m.status].label}</StatusPill>
                  </div>
                ))}
                {i.mails.length > 1 ? (
                  <p className="text-body-sm text-muted-foreground">
                    {countOf(i.mails.length, 'e-mail')}
                  </p>
                ) : null}
              </CardContent>
            </Card>
          ) : null}
        </div>
      </div>
      {draft && manages && params.get('issue') ? <IssueDialog invoice={i} onClose={close} /> : null}
    </div>
  );
}
