import type { Business, Location } from '@tably/domain';
import { Button, Card, CardContent, CardHeader, CardTitle } from '@tably/ui';
import { useFetcher } from 'react-router';
import { FormError, PageHeader, TextField, fail, type ActionResult } from '../components/bits';
import { api, apiOrThrow } from '../lib/api.server';
import { readLocationId } from '../lib/session.server';
import type { Route } from './+types/settings';

export const meta: Route.MetaFunction = () => [{ title: 'Settings · Tably HQ' }];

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
  return { business };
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

export default function Settings({ loaderData }: Route.ComponentProps) {
  const { business } = loaderData;
  const fetcher = useFetcher<typeof action>();
  return (
    <>
      <PageHeader title="Settings" description="Business details used on receipts and reports." />
      <div className="grid max-w-64 gap-2">
        <Card>
          <CardHeader>
            <CardTitle>{business.name}</CardTitle>
          </CardHeader>
          <CardContent>
            <fetcher.Form method="post" className="grid gap-2">
              <input type="hidden" name="id" value={business.id} />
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
              <TextField
                id="biz-tax"
                name="taxNumber"
                label="Tax ID"
                hint="Shown on receipts, for example your EIN or seller's permit number."
                defaultValue={business.taxNumber ?? ''}
              />
              <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
              {fetcher.data?.ok && fetcher.state === 'idle' ? (
                <p role="status" className="text-sm text-success">
                  Saved.
                </p>
              ) : null}
              <Button type="submit" disabled={fetcher.state !== 'idle'}>
                Save changes
              </Button>
            </fetcher.Form>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Currency and tax</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-1 text-sm">
            <p>
              <span className="text-muted-foreground">Currency:</span> US dollars ($)
            </p>
            <p className="text-muted-foreground">
              Menu prices are before tax. Sales tax is added at the till; set the rate under Menu ›
              Categories & tax.
            </p>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
