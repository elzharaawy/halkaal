import { INVOICE_SETTING_LABEL, invoiceNo, type InvoiceSettings } from '@tably/domain';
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
import { useFetcher } from 'react-router';
import {
  Field,
  FormError,
  PageHeader,
  SettingsTabs,
  TextField,
  type ActionResult,
} from '../components/bits';
import { useClock } from '../components/location-clock';
import { selectClass } from '../components/po-form';
import { apiOrThrow } from '../lib/api.server';
import { businessOf } from '../lib/customers.server';
import { countOf } from '../lib/invoices';
import { saveInvoiceSettings } from '../lib/invoices.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/settings-invoices';

export const meta: Route.MetaFunction = () => [{ title: 'Invoice settings · Tably HQ' }];
export const handle: PageHandle = { section: 'Settings', title: 'Invoices' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const { businessId } = await businessOf(request, context);
  return {
    settings: await apiOrThrow<InvoiceSettings>(
      context,
      `/businesses/${businessId}/invoice-settings`,
    ),
  };
}
export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  return saveInvoiceSettings(request, context);
}

const DUE_DAYS = [0, 7, 14, 30, 45, 60, 90];

/** Settings > Invoices (design `invoice-settings`). */
export default function InvoiceSettingsPage({ loaderData }: Route.ComponentProps) {
  const { settings: s } = loaderData;
  const fetcher = useFetcher<ActionResult>();
  const clock = useClock();
  const last = (value: string | null) => value ?? 'None yet';
  return (
    <div className="grid gap-3">
      <fetcher.Form
        method="post"
        // Fresh fields for another business, and once a save changed them.
        key={JSON.stringify([s.businessId, s.howToPay, s.dueDays, s.accountId, s.firstNumber])}
        className="grid gap-3"
      >
        <input type="hidden" name="businessId" value={s.businessId} />
        <PageHeader
          actions={
            <Button type="submit" disabled={fetcher.state !== 'idle'}>
              Save
            </Button>
          }
        />
        <SettingsTabs />
        <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
        {fetcher.data?.ok && fetcher.state === 'idle' ? (
          <p
            role="status"
            className="rounded-md bg-success-soft px-1.5 py-1 text-body text-success"
          >
            Saved
          </p>
        ) : null}
        <div className="grid items-start gap-2 lg:grid-cols-[minmax(0,1fr)_24rem]">
          <div className="grid gap-2">
            <Card>
              <CardHeader>
                <CardTitle>How to pay</CardTitle>
                <p className="text-body text-muted-foreground">
                  Printed on every invoice. Only owners change it, and each change is listed below.
                </p>
              </CardHeader>
              <CardContent className="grid gap-1.5">
                <textarea
                  name="howToPay"
                  aria-label="How to pay"
                  rows={4}
                  maxLength={600}
                  defaultValue={s.howToPay ?? ''}
                  placeholder="By bank to…"
                  className="w-full rounded-md border bg-surface px-1.5 py-1 text-body focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                />
                <p className="rounded-md bg-warning-soft px-1.5 py-1 text-body">
                  Changed bank details are a common fraud. Tell your customers by phone, not only by
                  e-mail.
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>For new invoices</CardTitle>
              </CardHeader>
              <CardContent className="grid gap-2 sm:grid-cols-2">
                <Field label="Due after" htmlFor="settings-due">
                  <select
                    id="settings-due"
                    name="dueDays"
                    className={selectClass}
                    defaultValue={s.dueDays ?? ''}
                  >
                    <option value="">The account’s own days</option>
                    {[...new Set([...DUE_DAYS, ...(s.dueDays === null ? [] : [s.dueDays])])]
                      .sort((a, b) => a - b)
                      .map((d) => (
                        <option key={d} value={d}>
                          {d === 0 ? 'On the invoice day' : countOf(d, 'day')}
                        </option>
                      ))}
                  </select>
                </Field>
                <Field label="Account for lines" htmlFor="settings-account">
                  <select
                    id="settings-account"
                    name="accountId"
                    className={selectClass}
                    defaultValue={s.accountId ?? ''}
                  >
                    <option value="">Chosen on each line</option>
                    {s.accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.code} {a.name}
                      </option>
                    ))}
                  </select>
                </Field>
              </CardContent>
            </Card>
          </div>
          <Card>
            <CardHeader>
              <CardTitle>Numbers</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-1.5">
              <TextField
                id="settings-first"
                name="firstNumber"
                label="First invoice"
                hint={
                  s.firstNumberFixed
                    ? 'Fixed: the first invoice is issued.'
                    : 'Can be changed until the first invoice is issued.'
                }
                defaultValue={invoiceNo(s.firstNumber)}
                readOnly={s.firstNumberFixed}
                maxLength={12}
                autoComplete="off"
                required
              />
              <dl className="grid gap-1 text-body tabular-nums">
                {(
                  [
                    ['Last quotation', last(s.lastQuotation)],
                    ['Last invoice', last(s.lastInvoice)],
                    ['Last credit note', last(s.lastCreditNote)],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label} className="flex justify-between gap-2">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            </CardContent>
          </Card>
        </div>
      </fetcher.Form>
      <Card className="overflow-hidden">
        <CardHeader>
          <CardTitle>Changes</CardTitle>
        </CardHeader>
        <Table aria-label="Changes">
          <TableHeader>
            <TableRow>
              <TableHead>When</TableHead>
              <TableHead>Who</TableHead>
              <TableHead>What</TableHead>
              <TableHead>Before</TableHead>
              <TableHead>After</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {s.changes.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="py-4 text-center text-muted-foreground">
                  Nothing was changed yet.
                </TableCell>
              </TableRow>
            ) : null}
            {s.changes.map((c, n) => (
              <TableRow key={n}>
                <TableCell className="whitespace-nowrap">{clock.dateTime(c.at)}</TableCell>
                <TableCell>{c.byName}</TableCell>
                <TableCell>{INVOICE_SETTING_LABEL[c.what]}</TableCell>
                <TableCell className="whitespace-pre-line">{c.before ?? '–'}</TableCell>
                <TableCell className="whitespace-pre-line">{c.after ?? '–'}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    </div>
  );
}
