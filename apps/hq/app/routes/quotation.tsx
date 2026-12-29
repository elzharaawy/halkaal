import {
  invoiceTaxLabel,
  lastSent,
  QUOTATION_STATE_LABEL,
  unsent,
  type Quotation,
  type QuotationVersion,
} from '@tably/domain';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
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
import { DiscardDialog } from '../components/invoices';
import { useClockOf } from '../components/location-clock';
import {
  CopyLink,
  MailQuotationDialog,
  RecordAnswerDialog,
  SendQuotationDialog,
  WithdrawQuotationDialog,
} from '../components/quotations';
import { useQueryLink } from '../components/sales-report-bar';
import { apiOrThrow } from '../lib/api.server';
import { formatMoney } from '../lib/money';
import { rateText, unitsText } from '../lib/purchasing';
import { QUOTATION_TONE } from '../lib/quotations';
import { quotationAction } from '../lib/quotations.server';
import { day } from '../lib/reports';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/quotation';

const titleOf = (q: Quotation) => q.number ?? `Draft for ${q.customer.name}`;

export const meta: Route.MetaFunction = ({ loaderData }) => [
  { title: `${loaderData ? titleOf(loaderData.quotation) : 'Quotation'} · Tably HQ` },
];
export const handle: PageHandle = {
  section: 'Customers · Quotations',
  title: 'Quotation',
  titleFrom: (d) => {
    const q = (d as { quotation?: Quotation } | undefined)?.quotation;
    return q ? titleOf(q) : null;
  },
};

export async function loader({ params, context }: Route.LoaderArgs) {
  return { quotation: await apiOrThrow<Quotation>(context, `/quotations/${params.id}`) };
}
export async function action({ request, context, params }: Route.ActionArgs) {
  return quotationAction(request, context, params.id);
}

function Lines({ version: v, about }: { version: QuotationVersion; about: string }) {
  return (
    <Card className="overflow-hidden">
      <CardHeader>
        <CardTitle>{v.title}</CardTitle>
        <p className="text-body-sm text-muted-foreground">{about}</p>
      </CardHeader>
      <Table aria-label={`Lines of version ${v.no}`}>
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
          {v.lines.map((l) => (
            <TableRow key={l.id} className="tabular-nums">
              <TableCell>
                {l.description}
                <span className="block text-body-sm text-muted-foreground">
                  {[
                    l.accountName,
                    l.discountMinor
                      ? `Discount ${formatMoney(l.discountMinor)}${l.discountPpm === null ? '' : ` (${rateText(l.discountPpm)}%)`}`
                      : null,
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
            <TableCell className="text-right">{formatMoney(v.taxMinor)}</TableCell>
            <TableCell className="text-right">{formatMoney(v.totalMinor)}</TableCell>
          </TableRow>
        </TableBody>
      </Table>
      {v.note || v.exempt ? (
        <div className="grid gap-0.5 border-t px-2 py-1.5 text-body">
          {v.note ? <p className="whitespace-pre-line">{v.note}</p> : null}
          {v.exempt ? (
            <p className="text-muted-foreground">
              No sales tax: {v.exempt.reason}, certificate {v.exempt.certificate}
            </p>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}

/** Design `quotation-yes`: what happened to it, newest first. */
function Story({ quotation: q }: { quotation: Quotation }) {
  const clock = useClockOf()(q.location.id);
  const many = q.versions.filter((v) => v.sent).length > 1;
  const steps: { key: string; at: string; text: ReactNode }[] = [
    { key: 'made', at: q.created.at, text: `Made by ${q.created.byName}` },
    ...q.versions.flatMap((v) => [
      ...(v.sent
        ? [
            {
              key: `sent-${v.id}`,
              at: v.sent.at,
              text: `${many ? `Version ${v.no} sent` : 'Sent'} by ${v.sent.byName}, prices until ${day(v.lastDay!)}`,
            },
          ]
        : []),
      ...(v.answer
        ? [
            {
              key: `answer-${v.id}`,
              at: v.answer.at,
              text: (
                <>
                  {v.answer.answer === 'yes' ? 'Accepted' : 'Declined'}
                  {many ? `, version ${v.no},` : ''} by {v.answer.name ?? 'the customer'}{' '}
                  {v.answer.recordedBy
                    ? `by phone or in person, written down by ${v.answer.recordedBy}`
                    : 'on the link'}
                  {v.answer.reason ? <span className="block">“{v.answer.reason}”</span> : null}
                </>
              ),
            },
          ]
        : []),
    ]),
    ...q.mails.map((m) => ({
      key: m.id,
      at: m.at,
      text: (
        <span className={m.status === 'failed' ? 'text-danger' : undefined}>
          {m.status === 'failed'
            ? 'The e-mail could not be sent'
            : m.status === 'sent'
              ? 'E-mailed'
              : 'Being e-mailed'}{' '}
          to {m.to ?? 'an address removed since'} by {m.byName}
        </span>
      ),
    })),
    ...(q.closed
      ? [
          {
            key: 'closed',
            at: q.closed.at,
            text: `${q.status === 'withdrawn' ? 'Withdrawn' : 'Thrown away'} by ${q.closed.byName}${q.closed.reason ? `: ${q.closed.reason}` : ''}`,
          },
        ]
      : []),
  ];
  // The same moment: the later step stays above.
  const newest = steps
    .map((s, n) => ({ ...s, n }))
    .sort((a, b) => b.at.localeCompare(a.at) || b.n - a.n);
  return (
    <Card>
      <CardHeader>
        <CardTitle>What happened</CardTitle>
      </CardHeader>
      <CardContent>
        <ol className="grid gap-1.5">
          {newest.map((s) => (
            <li key={s.key} className="text-body">
              <span className="block text-body-sm text-muted-foreground">
                {clock.dateTime(s.at)}
              </span>
              {s.text}
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}

const BAR = {
  waiting: 'bg-info-soft',
  accepted: 'bg-success-soft',
  declined: 'bg-danger-soft',
  ended: 'bg-warning-soft',
  withdrawn: 'bg-warning-soft',
  discarded: 'bg-warning-soft',
  draft: 'bg-info-soft',
} as const;

function Standing({ quotation: q }: { quotation: Quotation }) {
  const clock = useClockOf()(q.location.id);
  const sent = lastSent(q);
  const a = sent?.answer;
  const by = a ? `${a.name ?? 'The customer'} said ${a.answer} on ${clock.dateTime(a.at)}.` : '';
  const says = {
    draft: `It has no number yet, and nobody outside sees it. Last saved by ${q.updatedByName}.`,
    waiting: sent ? `They can say yes until ${day(sent.lastDay!)}.` : '',
    accepted:
      q.invoice?.status === 'draft'
        ? `${by} A draft invoice was made. It is not in the books until somebody issues it.`
        : q.invoice?.status === 'discarded'
          ? `${by} Its draft invoice was thrown away.`
          : `${by} It is invoice ${q.invoice?.number}.`,
    declined: `${by} Change it and send it again, or leave it.`,
    ended: sent
      ? `The last day was ${day(sent.lastDay!)}. Change it to send new prices, or write down an answer they give you.`
      : '',
    withdrawn: 'Its link does not work any more.',
    discarded: 'It was never sent.',
  }[q.state];
  return (
    <p
      role="status"
      className={`flex flex-wrap items-center gap-1.5 rounded-md px-2 py-1.5 text-body ${BAR[q.state]}`}
    >
      <StatusPill tone={QUOTATION_TONE[q.state]}>{QUOTATION_STATE_LABEL[q.state]}</StatusPill>
      <span>{says}</span>
    </p>
  );
}

export default function QuotationPage({ loaderData }: Route.ComponentProps) {
  const { quotation: q } = loaderData;
  const permissions = usePermissions();
  const [params] = useSearchParams();
  const link = useQueryLink();
  const navigate = useNavigate();
  const closeTo = link({ send: null });
  const close = useCallback(
    () => void navigate(closeTo, { replace: true, preventScrollReset: true }),
    [navigate, closeTo],
  );
  const sent = lastSent(q);
  const next = unsent(q);
  const open = ['draft', 'waiting', 'declined', 'ended'].includes(q.state);
  const asked = q.state === 'waiting' || q.state === 'ended';
  const older = q.versions.filter((v) => v !== next && v !== sent);
  return (
    <div className="grid gap-3">
      <PageHeader
        actions={
          <>
            {open && q.status === 'sent' ? <WithdrawQuotationDialog quotation={q} /> : null}
            {sent && q.status === 'sent' ? (
              <Button asChild variant="outline">
                <a href={`/quotations/${q.id}/pdf`} download>
                  Download PDF
                </a>
              </Button>
            ) : null}
            {q.state === 'waiting' && sent?.link && q.emailConfigured ? (
              <MailQuotationDialog quotation={q} />
            ) : null}
            {asked && sent ? <RecordAnswerDialog quotation={q} version={sent} /> : null}
            {q.status === 'draft' ? <DiscardDialog what="quotation" /> : null}
            {open ? (
              <Button asChild variant="outline">
                <Link to={`/quotations/${q.id}/edit`}>Change</Link>
              </Button>
            ) : null}
            {q.status === 'draft' ? (
              <Button asChild>
                <Link to={link({ send: '1' })} preventScrollReset>
                  Send…
                </Link>
              </Button>
            ) : null}
            {q.invoice && permissions.includes('invoices:view') ? (
              <Button asChild>
                <Link to={`/invoices/${q.invoice.id}`}>
                  {q.invoice.status === 'draft' ? 'Open the draft invoice' : 'Open the invoice'}
                </Link>
              </Button>
            ) : null}
          </>
        }
      />
      <Standing quotation={q} />
      {q.state === 'accepted' &&
      q.invoice?.status === 'draft' &&
      q.customer.id &&
      !q.customer.hasAccount ? (
        <p role="alert" className="rounded-md bg-warning-soft px-2 py-1.5 text-body text-warning">
          {q.customer.name} has no guest credit account. The invoice can be issued once they have
          one.
        </p>
      ) : null}
      {next && sent && open ? (
        <div className="flex flex-wrap items-center gap-1.5 rounded-md bg-warning-soft px-2 py-1.5">
          <p className="min-w-0 flex-1 text-body">
            <strong className="font-medium">A change is waiting.</strong> The customer still sees
            version {sent.no}. If they say yes to that one first, this change is dropped.
          </p>
          <DiscardDialog what="change" />
          <Button asChild>
            <Link to={link({ send: '1' })} preventScrollReset>
              Send the change…
            </Link>
          </Button>
        </div>
      ) : null}
      <div className="grid items-start gap-2 lg:grid-cols-[minmax(0,1fr)_348px]">
        <div className="grid gap-2">
          {next ? (
            <Lines version={next} about={sent ? 'The change, not sent yet.' : 'Not sent yet.'} />
          ) : null}
          {sent ? (
            <Lines
              version={sent}
              about={`Version ${sent.no}, as ${q.state === 'accepted' ? 'accepted' : 'sent'}.`}
            />
          ) : null}
          {older.map((v) => (
            <details key={v.id} className="group">
              <summary className="cursor-pointer text-body font-medium">
                Version {v.no}: {formatMoney(v.totalMinor)}
              </summary>
              <div className="pt-1">
                <Lines version={v} about={`Replaced by version ${v.no + 1}.`} />
              </div>
            </details>
          ))}
        </div>
        <div className="grid gap-2">
          <Card>
            <CardHeader>
              <CardTitle>
                {q.customer.id && permissions.includes('customers:manage') ? (
                  <Link to={`/customers/${q.customer.id}`} className="text-primary hover:underline">
                    {q.customer.name}
                  </Link>
                ) : (
                  q.customer.name
                )}
              </CardTitle>
              <p className="text-body-sm text-muted-foreground">{q.location.name}</p>
            </CardHeader>
            {sent || next ? (
              <CardContent className="grid gap-1.5">
                <dl className="grid gap-1 text-body tabular-nums">
                  {(sent ?? next!).taxes
                    .filter((t) => t.taxMinor !== 0)
                    .map((t) => (
                      <div key={`${t.name}-${t.ratePpm}`} className="flex justify-between gap-2">
                        <dt className="text-muted-foreground">{invoiceTaxLabel(t)}</dt>
                        <dd>{formatMoney(t.taxMinor)}</dd>
                      </div>
                    ))}
                  <div className="flex justify-between gap-2 font-semibold">
                    <dt>Total</dt>
                    <dd>{formatMoney((sent ?? next!).totalMinor)}</dd>
                  </div>
                </dl>
                {asked && sent ? (
                  sent.link ? (
                    <div className="grid gap-1 border-t pt-1.5">
                      <p className="text-body-sm text-muted-foreground">
                        Whoever has the link sees this quotation and can answer it.
                      </p>
                      <p data-testid="quotation-link" className="break-all text-body-sm">
                        {sent.link}
                      </p>
                      <div>
                        <CopyLink link={sent.link} />
                      </div>
                    </div>
                  ) : (
                    <p className="border-t pt-1.5 text-body-sm text-muted-foreground">
                      The link still works for whoever has it, but it cannot be shown any more:
                      change and send the quotation for a new one.
                    </p>
                  )
                ) : null}
              </CardContent>
            ) : null}
          </Card>
          <Story quotation={q} />
        </div>
      </div>
      {next && open && params.get('send') ? (
        <SendQuotationDialog quotation={q} version={next} onClose={close} />
      ) : null}
    </div>
  );
}
