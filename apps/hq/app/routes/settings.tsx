import { formatRate, type Business, type BusinessMenu, type Location } from '@tably/domain';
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
import { Link, useFetcher } from 'react-router';
import {
  FormError,
  PageHeader,
  SettingsTabs,
  TextField,
  fail,
  type ActionResult,
} from '../components/bits';
import { api, apiOrThrow } from '../lib/api.server';
import { readLocationId } from '../lib/session.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/settings';

export const meta: Route.MetaFunction = () => [{ title: 'Settings · Tably HQ' }];

export const handle: PageHandle = { section: 'Settings', title: 'Taxes & currency' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const [{ businesses }, { locations }] = await Promise.all([
    apiOrThrow<{ businesses: Business[] }>(context, '/businesses'),
    apiOrThrow<{ locations: Location[] }>(context, '/locations'),
  ]);
  // The business of the selected location, else the first one.
  const saved = await readLocationId(request);
  const businessId = locations.find((l) => l.id === saved)?.businessId ?? locations[0]?.businessId;
  const business = businesses.find((b) => b.id === businessId) ?? businesses[0];
  if (!business) throw new Response('No business found', { status: 404 });
  // Tax rates are edited in the menu builder; managers without menu access just do not see them.
  const menu = await api<BusinessMenu>(context, `/businesses/${business.id}/menu`);
  return { business, taxRates: menu.ok ? menu.data.taxCategories.filter((t) => t.isActive) : null };
}

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const result = await api(context, `/businesses/${text(form, 'id')}`, {
    method: 'PATCH',
    body: {
      name: text(form, 'name'),
      legalName: text(form, 'legalName') || null,
      taxNumber: text(form, 'taxNumber') || null,
    },
  });
  return result.ok ? { ok: true } : fail(result.error?.message ?? 'Something went wrong');
}

/** A read-only value laid out like a field. */
function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid gap-0.5">
      <div className="text-body-sm font-medium">{label}</div>
      <div className="flex h-5 items-center rounded-md border bg-muted px-1.5 text-body">
        {value}
      </div>
    </div>
  );
}

export default function Settings({ loaderData }: Route.ComponentProps) {
  const { business, taxRates } = loaderData;
  const fetcher = useFetcher<typeof action>();
  const saved = fetcher.data?.ok && fetcher.state === 'idle';
  return (
    <>
      <PageHeader
        description={`Applies to ${business.name}. Menu prices are before tax; sales tax is added at checkout.`}
        actions={
          <Button type="submit" form="business-settings" disabled={fetcher.state !== 'idle'}>
            Save changes
          </Button>
        }
      />
      <SettingsTabs />
      <fetcher.Form
        id="business-settings"
        method="post"
        className="grid items-start gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]"
      >
        <input type="hidden" name="id" value={business.id} />
        <div className="grid gap-3">
          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle>Tax rates</CardTitle>
              <Button asChild variant="outline">
                <Link to="/menu/setup">Manage rates</Link>
              </Button>
            </CardHeader>
            <CardContent>
              {taxRates ? (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Name</TableHead>
                      <TableHead className="text-right">Rate</TableHead>
                      <TableHead>Ledger account</TableHead>
                      <TableHead>
                        <span className="sr-only">Default</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {taxRates.map((t, i) => (
                      <TableRow key={t.id}>
                        <TableCell>{t.name}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatRate(t.ratePpm)}
                        </TableCell>
                        <TableCell>2100 Sales tax payable</TableCell>
                        <TableCell className="text-right">
                          {i === 0 ? <StatusPill tone="success">Default</StatusPill> : null}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : (
                <p className="text-muted-foreground">You need menu access to see the tax rates.</p>
              )}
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
          <Card>
            <CardHeader>
              <CardTitle>Business</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-2 sm:grid-cols-2">
              <TextField
                id="biz-name"
                name="name"
                label="Business name"
                defaultValue={business.name}
                required
              />
              <TextField
                id="biz-legal"
                name="legalName"
                label="Legal name"
                defaultValue={business.legalName ?? ''}
              />
            </CardContent>
          </Card>
        </div>
        <div className="grid gap-3">
          <Card>
            <CardHeader>
              <CardTitle>Currency</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-2">
              <Fact label="Trading currency" value="USD · US dollar" />
              <Fact label="Number format" value="$1,234.56" />
              <p className="text-body-sm text-muted-foreground">
                Money is shown with a $ sign and tabular figures, right-aligned.
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Tax registration</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-2">
              <TextField
                id="biz-tax"
                name="taxNumber"
                label="Tax ID (EIN)"
                hint="Shown on receipts, for example your EIN or seller's permit number."
                defaultValue={business.taxNumber ?? ''}
              />
              <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
              {saved ? (
                <p role="status" className="text-body text-success">
                  Saved.
                </p>
              ) : null}
            </CardContent>
          </Card>
        </div>
      </fetcher.Form>
    </>
  );
}
