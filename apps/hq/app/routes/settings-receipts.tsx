import {
  computeTax,
  DEFAULT_RECEIPT_FOOTER,
  RECEIPT_FOOTER_MAX,
  RECEIPT_TYPES,
  type Receipt,
  type ReceiptSettingsView,
} from '@tably/domain';
import { Button, Card, CardContent, CardHeader, CardTitle, ReceiptPaper } from '@tably/ui';
import { ImagePlus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useFetcher } from 'react-router';
import {
  fail,
  Field,
  FormError,
  PageHeader,
  SettingsTabs,
  TextField,
  type ActionResult,
} from '../components/bits';
import { apiOrThrow } from '../lib/api.server';
import { send, text } from '../lib/bank.server';
import { PHOTO_TOO_LARGE, photoOf } from '../lib/photo.server';
import { loadVenue } from '../lib/venue.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/settings-receipts';

export const meta: Route.MetaFunction = () => [{ title: 'Receipts · Tably HQ' }];
export const handle: PageHandle = { section: 'Settings', title: 'Receipts' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const venue = await loadVenue(request, context);
  return {
    settings: await apiOrThrow<ReceiptSettingsView>(
      context,
      `/locations/${venue.id}/receipt-settings`,
    ),
    now: new Date().toISOString(),
  };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const locationId = text(form, 'locationId');
  if (!/^[0-9a-f-]{36}$/.test(locationId)) return fail('Something went wrong');
  const path = `/locations/${locationId}`;
  switch (text(form, 'intent')) {
    case 'logo': {
      const photo = await photoOf(form);
      if (photo === null) return fail(PHOTO_TOO_LARGE);
      return photo
        ? send(context, `${path}/receipt-logo`, { photo }, 'PUT')
        : fail('Choose a picture');
    }
    case 'remove-logo':
      return send(context, `${path}/receipt-logo`, undefined, 'DELETE');
    default:
      return send(
        context,
        `${path}/receipt-settings`,
        {
          footer: text(form, 'footer') || null,
          showAddress: form.get('showAddress') === 'on',
          showTaxNumber: form.get('showTaxNumber') === 'on',
          taxNumber: text(form, 'taxNumber') || null,
          addressLine1: text(form, 'addressLine1') || null,
          city: text(form, 'city') || null,
          postcode: text(form, 'postcode') || null,
        },
        'PUT',
      );
  }
}

const RATE = 88_750;

/** A made-up bill with what is typed on the page; `receiptOf` puts the same things on a real one. */
function sample(s: ReceiptSettingsView, at: string): Receipt {
  const lines = [
    { name: 'Margherita', quantity: 1, modifiers: ['Extra basil'], netMinor: 1450 },
    { name: 'Lemonade', quantity: 2, modifiers: [], netMinor: 800 },
  ].map((l) => ({ ...l, complimentary: 0 }));
  const net = lines.reduce((n, l) => n + l.netMinor, 0);
  const tax = lines.reduce((n, l) => n + computeTax(l.netMinor, RATE).taxMinor, 0);
  const total = net + tax;
  return {
    businessName: s.businessName,
    legalName: s.legalName,
    taxNumber: s.showTaxNumber ? s.taxNumber : null,
    locationName: s.locationName,
    address: s.showAddress
      ? [s.addressLine1, [s.city, s.postcode].filter(Boolean).join(' ')].filter(
          (x): x is string => !!x,
        )
      : [],
    orderNumber: 128,
    tableName: '12',
    orderType: 'dine_in',
    serverName: 'Marco Rossi',
    openedAt: at,
    closedAt: at,
    timezone: s.timezone,
    lines,
    subtotalMinor: net,
    taxes: [{ ratePpm: RATE, taxMinor: tax }],
    totalMinor: total,
    payments: [],
    paidMinor: total,
    tipsMinor: 0,
    refundedMinor: 0,
    refundedTipsMinor: 0,
    balanceMinor: 0,
    footer: s.footer?.trim() || DEFAULT_RECEIPT_FOOTER,
    logoPhotoId: s.logoPhotoId,
  };
}

/** Settings > Receipts (no design of its own): what guests read on their bill, beside how it will look. */
export default function ReceiptsPage({ loaderData }: Route.ComponentProps) {
  // Another location is another form.
  return <Receipts key={loaderData.settings.locationId} {...loaderData} />;
}

function Receipts({ settings, now }: { settings: ReceiptSettingsView; now: string }) {
  const save = useFetcher<typeof action>();
  const logo = useFetcher<typeof action>();
  const [typed, setTyped] = useState({
    addressLine1: settings.addressLine1 ?? '',
    city: settings.city ?? '',
    postcode: settings.postcode ?? '',
    taxNumber: settings.taxNumber ?? '',
    footer: settings.footer ?? '',
    showAddress: settings.showAddress,
    showTaxNumber: settings.showTaxNumber,
  });
  const field = (name: 'addressLine1' | 'city' | 'postcode' | 'taxNumber') => ({
    id: name,
    value: typed[name],
    onChange: (e: { currentTarget: { value: string } }) => {
      const { value } = e.currentTarget;
      setTyped((t) => ({ ...t, [name]: value }));
    },
  });
  const toggle = (name: 'showAddress' | 'showTaxNumber', label: string) => (
    <label className="flex items-center gap-1">
      <input
        type="checkbox"
        name={name}
        checked={typed[name]}
        onChange={(e) => {
          const { checked } = e.currentTarget;
          setTyped((t) => ({ ...t, [name]: checked }));
        }}
        className="size-2 accent-primary"
      />
      {label}
    </label>
  );
  const error = (f: typeof save) => (f.data && !f.data.ok ? f.data.error : null);
  const busy = logo.state !== 'idle';
  return (
    <>
      <PageHeader description="What guests read on their receipt, on paper and on the tablets." />
      <SettingsTabs />
      <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_400px]">
        <div className="grid gap-3">
          <Card>
            <CardHeader>
              <CardTitle>Logo</CardTitle>
              <p className="text-body text-muted-foreground">
                For every location of {settings.businessName}. Printers print it in black and white:
                a dark logo on a light background comes out best.
              </p>
            </CardHeader>
            <CardContent className="grid gap-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <logo.Form method="post" encType="multipart/form-data">
                  <input type="hidden" name="intent" value="logo" />
                  <input type="hidden" name="locationId" value={settings.locationId} />
                  <Button asChild variant="outline">
                    <label className="cursor-pointer focus-within:ring-2 focus-within:ring-primary">
                      <ImagePlus aria-hidden />
                      {busy ? 'Saving…' : settings.logoPhotoId ? 'Change logo' : 'Add a logo'}
                      <input
                        type="file"
                        name="photo"
                        aria-label="Logo"
                        className="sr-only"
                        disabled={busy}
                        accept={RECEIPT_TYPES.join(',')}
                        onChange={(e) => {
                          if (e.currentTarget.files?.length) void logo.submit(e.currentTarget.form);
                        }}
                      />
                    </label>
                  </Button>
                </logo.Form>
                {settings.logoPhotoId ? (
                  <logo.Form method="post">
                    <input type="hidden" name="intent" value="remove-logo" />
                    <input type="hidden" name="locationId" value={settings.locationId} />
                    <Button type="submit" variant="ghost" disabled={busy}>
                      <Trash2 aria-hidden /> Remove logo
                    </Button>
                  </logo.Form>
                ) : null}
                <span className="text-body-sm text-muted-foreground">
                  JPEG, PNG or WebP, up to 5 MB
                </span>
              </div>
              <FormError message={error(logo)} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>On the receipt</CardTitle>
            </CardHeader>
            <CardContent>
              <save.Form method="post" className="grid gap-2">
                <input type="hidden" name="intent" value="save" />
                <input type="hidden" name="locationId" value={settings.locationId} />
                <fieldset className="grid gap-2">
                  <legend className="mb-1 font-medium">Address of {settings.locationName}</legend>
                  <TextField label="Street" maxLength={200} {...field('addressLine1')} />
                  <div className="grid gap-2 sm:grid-cols-2">
                    <TextField label="City and state" maxLength={120} {...field('city')} />
                    <TextField label="ZIP code" maxLength={20} {...field('postcode')} />
                  </div>
                  {toggle('showAddress', 'Show the address')}
                </fieldset>
                <TextField
                  label="Tax number (EIN)"
                  maxLength={40}
                  hint="For the whole business; also on Taxes & currency."
                  {...field('taxNumber')}
                />
                {toggle('showTaxNumber', 'Show the tax number')}
                <Field
                  label="Footer"
                  htmlFor="footer"
                  hint="A few lines for the whole business: a thank-you, your website, your return policy."
                >
                  <textarea
                    id="footer"
                    name="footer"
                    rows={4}
                    maxLength={RECEIPT_FOOTER_MAX}
                    placeholder={DEFAULT_RECEIPT_FOOTER}
                    value={typed.footer}
                    onChange={(e) => {
                      const { value } = e.currentTarget;
                      setTyped((t) => ({ ...t, footer: value }));
                    }}
                    className="rounded-md border bg-surface p-1.5 text-body-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  />
                </Field>
                <FormError message={error(save)} />
                <div className="flex items-center gap-1.5">
                  <Button type="submit" disabled={save.state !== 'idle'}>
                    Save receipt
                  </Button>
                  {save.state === 'idle' && save.data?.ok ? (
                    <p role="status" className="text-body text-success">
                      Saved.
                    </p>
                  ) : null}
                </div>
              </save.Form>
            </CardContent>
          </Card>
        </div>
        <section aria-label="Preview" className="grid justify-items-center gap-1.5">
          <h2 className="justify-self-start font-semibold">Preview</h2>
          <ReceiptPaper
            label="Receipt preview"
            receipt={sample({ ...settings, ...typed }, now)}
            logoUrl={settings.logoPhotoId ? `/photos/${settings.logoPhotoId}?size=full` : null}
          />
          <p className="text-body-sm text-muted-foreground">
            A made-up bill. Receipt printers use their own letters and no accents.
          </p>
        </section>
      </div>
    </>
  );
}
