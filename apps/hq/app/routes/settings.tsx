import {
  formatRate,
  secondCurrencyInputSchema,
  readRate,
  type Business,
  type BusinessMenu,
  type Location,
  type SecondCurrency,
  type TaxCategory,
} from '@tably/domain';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import type { ReactNode } from 'react';
import { Link, useFetcher } from 'react-router';
import {
  Field,
  FormError,
  PageHeader,
  SettingsTabs,
  TextField,
  fail,
  type ActionResult,
} from '../components/bits';
import { selectClass } from '../components/po-form';
import { SecondCurrencyPart } from '../components/second-currency';
import { api, apiOrThrow, type Ctx } from '../lib/api.server';
import { send, text } from '../lib/bank.server';
import { viewerNow } from '../lib/page-access.server';
import { readLocationId } from '../lib/session.server';
import { settingsParts } from '../lib/settings';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/settings';

const MONTH_NAMES = Array.from({ length: 12 }, (_, i) =>
  new Date(Date.UTC(2026, i, 1)).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' }),
);

/** The one form of "Save changes". Its fields stand in two sections with the second currency's forms between, so they name it. */
const FORM = 'business-settings';

export const meta: Route.MetaFunction = () => [{ title: 'Taxes & currency · Tably HQ' }];

export const handle: PageHandle = { section: 'Settings', title: 'Taxes & currency' };

interface Taxes {
  business: Business;
  /** Tax rates are edited in the menu builder; null for somebody without menu access, who just does not see them. */
  rates: TaxCategory[] | null;
}

async function loadTaxes(context: Ctx, businessId: string | undefined): Promise<Taxes> {
  const { businesses } = await apiOrThrow<{ businesses: Business[] }>(context, '/businesses');
  const business = businesses.find((b) => b.id === businessId) ?? businesses[0];
  if (!business) throw new Response('No business found', { status: 404 });
  const menu = await api<BusinessMenu>(context, `/businesses/${business.id}/menu`);
  return { business, rates: menu.ok ? menu.data.taxCategories.filter((t) => t.isActive) : null };
}

export async function loader({ request, context }: Route.LoaderArgs) {
  // What is not theirs is not asked for: then it cannot be in what the browser gets either.
  const parts = settingsParts(await viewerNow(context));
  const { locations } = await apiOrThrow<{ locations: Location[] }>(context, '/locations');
  // Every part is the business of the location HQ is on, else of the first one.
  const saved = await readLocationId(request);
  const location = locations.find((l) => l.id === saved) ?? locations[0];
  const taxes = parts.business ? await loadTaxes(context, location?.businessId) : null;
  const second =
    parts.second && location
      ? await apiOrThrow<SecondCurrency>(
          context,
          `/businesses/${location.businessId}/second-currency`,
        )
      : null;
  if (!taxes && !second) throw new Response('Add a location first', { status: 404 });
  return { businessName: taxes?.business.name ?? location?.businessName ?? '', taxes, second };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const businessId = text(form, 'businessId');
  if (!/^[0-9a-f-]{36}$/.test(businessId)) return fail('Something went wrong');
  const path = `/businesses/${businessId}`;
  switch (text(form, 'intent')) {
    case 'business':
      return send(
        context,
        path,
        {
          name: text(form, 'name'),
          legalName: text(form, 'legalName') || null,
          taxNumber: text(form, 'taxNumber') || null,
          fiscalYearStartMonth: Number(text(form, 'fiscalYearStartMonth') || 1),
          // Not on the page for somebody who may not see the rates.
          defaultTaxCategoryId: text(form, 'defaultTaxCategoryId') || undefined,
        },
        'PATCH',
      );
    case 'rate': {
      const rateMilli = readRate(text(form, 'rate'));
      if (rateMilli === null) return fail('Type the rate as a number, like 571.5');
      const confirmJump = text(form, 'confirmJump') === 'yes';
      return send(context, `${path}/second-currency/rate`, { rateMilli, confirmJump }, 'PUT');
    }
    case 'second-currency': {
      const read = secondCurrencyInputSchema.safeParse({
        enabled: text(form, 'enabled') === 'yes',
        step: Number(text(form, 'step')),
      });
      return read.success
        ? send(context, `${path}/second-currency`, read.data, 'PUT')
        : fail('Something went wrong');
    }
    default:
      return fail('Something went wrong');
  }
}

/** A read-only value laid out like a field. */
function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid gap-0.5">
      <div className="text-body-sm font-medium">{label}</div>
      <div className="flex min-h-5 items-center rounded-md border bg-muted px-1.5 py-0.5 text-body">
        {value}
      </div>
    </div>
  );
}

/** One of the page's three sections; its address is `/settings#<id>`. */
function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className="grid scroll-mt-10 grid-cols-1 gap-2"
    >
      <h2 id={`${id}-title`} className="text-title font-semibold">
        {title}
      </h2>
      {children}
    </section>
  );
}

function TaxesSection({ taxes: { business, rates } }: { taxes: Taxes }) {
  return (
    <Section id="taxes" title="Taxes">
      <div className="grid grid-cols-1 items-start gap-2 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:grid-rows-[auto_1fr]">
        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>Tax rates</CardTitle>
            <Button asChild variant="outline">
              <Link to="/menu/setup">Manage rates</Link>
            </Button>
          </CardHeader>
          <CardContent>
            {rates ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead className="text-right">Rate</TableHead>
                    <TableHead>Ledger account</TableHead>
                    <TableHead>Default</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rates.map((t) => (
                    <TableRow key={t.id}>
                      <TableCell>{t.name}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatRate(t.ratePpm)}
                      </TableCell>
                      <TableCell>2100 Sales tax payable</TableCell>
                      <TableCell>
                        <input
                          type="radio"
                          form={FORM}
                          name="defaultTaxCategoryId"
                          value={t.id}
                          aria-label={`${t.name} is the default`}
                          defaultChecked={t.id === business.defaultTaxCategoryId}
                          className="size-2 accent-primary"
                        />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
                <TableCaption className="my-1 px-2 text-left text-body-sm text-muted-foreground">
                  New menu items start with the default rate. Items you already have keep theirs.
                </TableCaption>
              </Table>
            ) : (
              <p className="text-muted-foreground">You need menu access to see the tax rates.</p>
            )}
          </CardContent>
        </Card>
        <Card className="lg:row-span-2">
          <CardHeader>
            <CardTitle>Tax registration</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2">
            <TextField
              id="biz-tax"
              form={FORM}
              name="taxNumber"
              label="Tax ID (EIN)"
              hint="Shown on receipts, for example your EIN or seller's permit number."
              defaultValue={business.taxNumber ?? ''}
            />
            <Field
              label="Fiscal year starts in"
              htmlFor="biz-fiscal"
              hint="The balance sheet's current-year result counts from the first day of this month."
            >
              <select
                id="biz-fiscal"
                form={FORM}
                name="fiscalYearStartMonth"
                defaultValue={business.fiscalYearStartMonth}
                className={selectClass}
              >
                {MONTH_NAMES.map((m, i) => (
                  <option key={m} value={i + 1}>
                    {m}
                  </option>
                ))}
              </select>
            </Field>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Price display</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2 sm:grid-cols-2">
            <Fact label="Menu prices are" value="Before tax (tax added at checkout)" />
            <Fact label="Rounding" value="Per line, half-even" />
          </CardContent>
        </Card>
      </div>
    </Section>
  );
}

function BusinessSection({ business }: { business: Business }) {
  return (
    <Section id="business" title="Business">
      <Card>
        <CardContent className="grid gap-2 pt-2 sm:grid-cols-2">
          <TextField
            id="biz-name"
            form={FORM}
            name="name"
            label="Business name"
            defaultValue={business.name}
            required
          />
          <TextField
            id="biz-legal"
            form={FORM}
            name="legalName"
            label="Legal name"
            defaultValue={business.legalName ?? ''}
          />
        </CardContent>
      </Card>
    </Section>
  );
}

export default function Settings({ loaderData }: Route.ComponentProps) {
  // Fresh fields for another business. Nothing else may start them anew: what is typed in one part stays when another is saved.
  const { taxes, second } = loaderData;
  return <Page key={taxes?.business.id ?? second?.businessId} {...loaderData} />;
}

function Page({ businessName, taxes, second }: Route.ComponentProps['loaderData']) {
  const fetcher = useFetcher<typeof action>();
  const saved = fetcher.data?.ok && fetcher.state === 'idle';
  return (
    <div className="grid grid-cols-1 gap-4">
      <div>
        <PageHeader
          description={`Applies to ${businessName}. ${
            taxes
              ? 'Menu prices are before tax; sales tax is added at checkout.'
              : 'Money stays in dollars; a printed bill can show a second currency too.'
          }`}
          actions={
            taxes ? (
              <Button type="submit" form={FORM} disabled={fetcher.state !== 'idle'}>
                Save changes
              </Button>
            ) : null
          }
        />
        <SettingsTabs />
        {taxes ? (
          <fetcher.Form id={FORM} method="post" className="grid gap-1">
            <input type="hidden" name="intent" value="business" />
            <input type="hidden" name="businessId" value={taxes.business.id} />
            <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
            {saved ? (
              <p role="status" className="text-body text-success">
                Saved.
              </p>
            ) : null}
          </fetcher.Form>
        ) : null}
        {taxes && second?.old ? (
          <p className="text-body">
            <a href="#second-currency" className="font-medium text-primary underline">
              The rate of the second currency is old.
            </a>
          </p>
        ) : null}
      </div>
      {taxes ? <TaxesSection taxes={taxes} /> : null}
      <Section id="currency" title="Currency">
        {taxes ? (
          <Card>
            <CardContent className="grid gap-2 pt-2 sm:grid-cols-2">
              <Fact label="Trading currency" value="USD · US dollar" />
              <Fact label="Number format" value="$1,234.56" />
              <p className="text-body-sm text-muted-foreground sm:col-span-2">
                Money is shown with a $ sign and tabular figures, right-aligned.
              </p>
            </CardContent>
          </Card>
        ) : null}
        {second ? <SecondCurrencyPart now={second} /> : null}
      </Section>
      {taxes ? <BusinessSection business={taxes.business} /> : null}
    </div>
  );
}
