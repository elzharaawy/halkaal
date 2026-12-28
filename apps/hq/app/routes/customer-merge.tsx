import type { MergeSide } from '@tably/domain';
import {
  Button,
  Card,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { type ReactNode } from 'react';
import { Link, useFetcher } from 'react-router';
import { FormError, type ActionResult } from '../components/bits';
import { CreditPill } from '../components/customers';
import { ListSearch } from '../components/list-search';
import { customerAction, loadMerge } from '../lib/customers.server';
import { formatMoney } from '../lib/money';
import { day } from '../lib/reports';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/customer-merge';

export const meta: Route.MetaFunction = () => [{ title: 'Merge customers · Tably HQ' }];
export const handle: PageHandle = { section: 'Customers', title: 'Merge customers' };

export async function loader({ request, context, params }: Route.LoaderArgs) {
  return loadMerge(request, context, params.customerId);
}
export async function action({ request, context }: Route.ActionArgs) {
  return customerAction(request, context);
}

const none = <span className="text-muted-foreground">None</span>;
const balance = (owed: number) =>
  owed < 0 ? `${formatMoney(-owed)} in credit` : formatMoney(owed);

function rowsFor(today: string): { label: string; show: (s: MergeSide) => ReactNode }[] {
  return [
    { label: 'Name', show: (s) => s.name },
    { label: 'Phone', show: (s) => s.phone ?? none },
    { label: 'E-mail', show: (s) => s.email ?? none },
    {
      label: 'Offers by e-mail',
      show: (s) => (s.offersOkOn ? `Yes, since ${day(s.offersOkOn)}` : 'No'),
    },
    {
      label: 'Note',
      show: (s) => (s.note ? <span className="whitespace-pre-line">{s.note}</span> : none),
    },
    {
      label: 'Billing address',
      show: (s) =>
        s.billingAddress ? <span className="whitespace-pre-line">{s.billingAddress}</span> : none,
    },
    { label: 'Tax number', show: (s) => s.taxNumber ?? none },
    {
      label: 'Pays no sales tax',
      show: (s) => (s.exempt ? `${s.exempt.reason}, ${s.exempt.certificate}` : 'No'),
    },
    { label: 'Customer since', show: (s) => day(s.since) },
    { label: 'Paid bills', show: (s) => s.visits },
    { label: 'Spent before tax', show: (s) => formatMoney(s.spentMinor) },
    { label: 'Owes', show: (s) => (s.credit ? balance(s.credit.owedMinor) : 'No account') },
    {
      label: 'Credit limit',
      show: (s) =>
        s.credit
          ? `${formatMoney(s.credit.limitMinor)}, pays within ${s.credit.dueDays} days`
          : none,
    },
    {
      label: 'Account',
      show: (s) => (s.credit ? <CreditPill credit={s.credit} today={today} /> : none),
    },
  ];
}

export default function CustomerMergePage({ loaderData }: Route.ComponentProps) {
  const { customer: c, choices, preview, q } = loaderData;
  const fetcher = useFetcher<ActionResult>();
  const busy = fetcher.state !== 'idle';
  return (
    <div className="grid gap-3">
      <h2 className="text-title font-semibold">
        <Link to="/customers" className="text-primary hover:underline">
          Customers
        </Link>{' '}
        <span className="text-muted-foreground">/</span>{' '}
        <Link to={`/customers/${c.id}`} className="text-primary hover:underline">
          {c.name}
        </Link>{' '}
        <span className="text-muted-foreground">/</span> Merge a copy
      </h2>
      {preview ? (
        <>
          <Card className="overflow-hidden p-0">
            <Table aria-label="What the merge does">
              <TableHeader>
                <TableRow>
                  <TableHead>
                    <span className="sr-only">Detail</span>
                  </TableHead>
                  <TableHead>Keep</TableHead>
                  <TableHead>Merge into it</TableHead>
                  <TableHead>After</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rowsFor(c.today).map((r) => (
                  <TableRow key={r.label} className="align-top tabular-nums">
                    <TableCell className="text-muted-foreground">{r.label}</TableCell>
                    <TableCell>{r.show(preview.keep)}</TableCell>
                    <TableCell>{r.show(preview.other)}</TableCell>
                    <TableCell className="font-medium">{r.show(preview.after)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
          <div className="grid gap-1 text-body">
            {preview.dropped.length > 0 ? (
              <p className="rounded-md bg-warning-soft px-1.5 py-1 text-warning">
                Not kept from the other copy:{' '}
                {preview.dropped.map((d) => `${d.label} ${d.value}`).join(' · ')}
              </p>
            ) : null}
            <p>
              All bills, payments and what is owed move to {preview.keep.name}. Bills that a
              location still sends later for the other copy go there too. Your name is recorded.{' '}
              <strong className="font-semibold">A merge cannot be undone.</strong>
            </p>
          </div>
          <fetcher.Form method="post" className="flex flex-wrap items-center gap-1">
            <input type="hidden" name="intent" value="merge" />
            <input type="hidden" name="id" value={preview.keepId} />
            <input type="hidden" name="otherId" value={preview.otherId} />
            <input type="hidden" name="version" value={preview.version} />
            <Button type="submit" disabled={busy}>
              Merge into {preview.keep.name}
            </Button>
            <Button asChild variant="outline">
              <Link to={`/customers/${preview.otherId}/merge?with=${preview.keepId}`}>
                Keep the other one instead
              </Link>
            </Button>
            <Button asChild variant="ghost">
              <Link to={`/customers/${c.id}`}>Cancel</Link>
            </Button>
          </fetcher.Form>
          <FormError
            message={fetcher.data && !fetcher.data.ok ? (fetcher.data.error ?? null) : null}
          />
        </>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-body text-muted-foreground">
              Choose the other copy of {c.name}
              {c.phone ? `, ${c.phone}` : ''}. You see what happens before anything is changed.
            </p>
            <ListSearch
              id="merge-search"
              label="Search customers"
              placeholder="Name, phone or e-mail"
            />
          </div>
          <Card className="overflow-hidden p-0">
            <Table aria-label="Customers to choose from">
              <TableHeader>
                <TableRow>
                  <TableHead>Customer</TableHead>
                  <TableHead>Phone</TableHead>
                  <TableHead className="text-right">Paid bills</TableHead>
                  <TableHead className="text-right">Owes</TableHead>
                  <TableHead>
                    <span className="sr-only">Choose</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {choices.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="py-4 text-center text-muted-foreground">
                      {q ? `Nobody else matches “${q}”.` : 'There is nobody else.'}
                    </TableCell>
                  </TableRow>
                ) : null}
                {choices.map((r) => (
                  <TableRow key={r.id} className="tabular-nums">
                    <TableCell className="font-medium">{r.name}</TableCell>
                    <TableCell>{r.phone ?? none}</TableCell>
                    <TableCell className="text-right">{r.visits}</TableCell>
                    <TableCell className="text-right">
                      {r.credit ? balance(r.credit.owedMinor) : 'No account'}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button asChild variant="outline" size="sm">
                        <Link
                          to={`/customers/${c.id}/merge?with=${r.id}`}
                          aria-label={`Choose ${r.name}${r.phone ? `, ${r.phone}` : ''}`}
                        >
                          Choose
                        </Link>
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        </>
      )}
    </div>
  );
}
