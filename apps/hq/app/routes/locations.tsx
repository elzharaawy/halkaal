import type { Business, Location } from '@tably/domain';
import {
  Button,
  Modal,
  ModalClose,
  ModalContent,
  ModalFooter,
  ModalTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetContent,
  SheetTrigger,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { Pencil, Plus } from 'lucide-react';
import { Link, useFetcher } from 'react-router';
import {
  Field,
  FormError,
  PageHeader,
  SettingsTabs,
  TextField,
  fail,
  useDialogState,
  type ActionResult,
} from '../components/bits';
import { selectClass } from '../components/po-form';
import { api, apiOrThrow } from '../lib/api.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/locations';

export const meta: Route.MetaFunction = () => [{ title: 'Locations · Tably HQ' }];

export const handle: PageHandle = { section: 'Settings', title: 'Locations' };

export async function loader({ context }: Route.LoaderArgs) {
  const [locs, biz] = await Promise.all([
    apiOrThrow<{ locations: Location[] }>(context, '/locations'),
    apiOrThrow<{ businesses: Business[] }>(context, '/businesses'),
  ]);
  return { locations: locs.locations, businesses: biz.businesses };
}

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();
const optional = (form: FormData, key: string) => text(form, key) || null;

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const intent = text(form, 'intent');
  const body = {
    name: text(form, 'name'),
    addressLine1: optional(form, 'addressLine1'),
    city: optional(form, 'city'),
    postcode: optional(form, 'postcode'),
    timezone: text(form, 'timezone') || 'Europe/London',
    dayRolloverHour: Number(text(form, 'dayRolloverHour') || 4),
  };
  const result =
    intent === 'create'
      ? await api(context, '/locations', {
          method: 'POST',
          body: {
            ...body,
            businessId: text(form, 'businessId'),
            kind: text(form, 'kind') === 'head_office' ? 'head_office' : 'venue',
          },
        })
      : intent === 'update'
        ? await api(context, `/locations/${text(form, 'id')}`, { method: 'PATCH', body })
        : null;
  if (!result) return fail('Unknown action');
  return result.ok ? { ok: true } : fail(result.error?.message ?? 'Something went wrong');
}

function LocationForm({ location }: { location: Location }) {
  const fetcher = useFetcher<typeof action>();
  const busy = fetcher.state !== 'idle';
  const prefix = `edit-${location.id}`;
  return (
    <fetcher.Form method="post" className="grid gap-2">
      <input type="hidden" name="intent" value="update" />
      <input type="hidden" name="id" value={location.id} />
      <TextField
        id={`${prefix}-name`}
        name="name"
        label="Name"
        defaultValue={location.name}
        required
      />
      <TextField
        id={`${prefix}-address`}
        name="addressLine1"
        label="Address"
        defaultValue={location.addressLine1 ?? ''}
      />
      <div className="grid grid-cols-2 gap-2">
        <TextField
          id={`${prefix}-city`}
          name="city"
          label="City"
          defaultValue={location.city ?? ''}
        />
        <TextField
          id={`${prefix}-postcode`}
          name="postcode"
          label="Postcode"
          defaultValue={location.postcode ?? ''}
        />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <TextField
          id={`${prefix}-tz`}
          name="timezone"
          label="Time zone"
          defaultValue={location.timezone ?? 'Europe/London'}
          required
        />
        <TextField
          id={`${prefix}-rollover`}
          name="dayRolloverHour"
          type="number"
          min={0}
          max={12}
          label="Trading day starts at"
          hint="Local hour (0–12). Sales before it count towards yesterday."
          defaultValue={location.dayRolloverHour ?? 4}
          required
        />
      </div>
      <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
      {fetcher.data?.ok && !busy ? <p className="text-sm text-success">Saved.</p> : null}
      <ModalFooter>
        <ModalClose asChild>
          <Button variant="outline" type="button">
            Close
          </Button>
        </ModalClose>
        <Button type="submit" disabled={busy}>
          {busy ? 'Saving…' : 'Save changes'}
        </Button>
      </ModalFooter>
    </fetcher.Form>
  );
}

function AddLocation({ businesses }: { businesses: Business[] }) {
  const fetcher = useFetcher<typeof action>({ key: 'add-location' });
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button>
          <Plus aria-hidden /> Add location
        </Button>
      </ModalTrigger>
      <ModalContent
        title="Add location"
        description="A venue where you trade: it gets its own terminals, staff and menu."
      >
        <AddForm businesses={businesses} fetcherKey="add-location" />
      </ModalContent>
    </Modal>
  );
}

/** Same as LocationForm(create) but bound to the dialog's fetcher so the dialog can close on success. */
function AddForm({ businesses, fetcherKey }: { businesses: Business[]; fetcherKey: string }) {
  const fetcher = useFetcher<typeof action>({ key: fetcherKey });
  const busy = fetcher.state !== 'idle';
  return (
    <fetcher.Form method="post" className="grid gap-2">
      <input type="hidden" name="intent" value="create" />
      <Field label="Business" htmlFor="new-business">
        <Select name="businessId" defaultValue={businesses[0]?.id}>
          <SelectTrigger id="new-business">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {businesses.map((b) => (
              <SelectItem key={b.id} value={b.id}>
                {b.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <TextField id="new-name" name="name" label="Name" required />
      <Field
        label="Kind"
        htmlFor="new-kind"
        hint="A head office carries overheads only: no tables, tills, devices or stock. One per business; it cannot be changed later."
      >
        <select id="new-kind" name="kind" defaultValue="venue" className={selectClass}>
          <option value="venue">Venue</option>
          <option value="head_office">Head office</option>
        </select>
      </Field>
      <TextField id="new-address" name="addressLine1" label="Address" />
      <div className="grid grid-cols-2 gap-2">
        <TextField id="new-city" name="city" label="City" />
        <TextField id="new-postcode" name="postcode" label="Postcode" />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <TextField
          id="new-tz"
          name="timezone"
          label="Time zone"
          defaultValue="Europe/London"
          required
        />
        <TextField
          id="new-rollover"
          name="dayRolloverHour"
          type="number"
          min={0}
          max={12}
          label="Trading day starts at"
          hint="Local hour (0–12). Sales before it count towards yesterday."
          defaultValue={4}
          required
        />
      </div>
      <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
      <ModalFooter>
        <ModalClose asChild>
          <Button variant="outline" type="button">
            Cancel
          </Button>
        </ModalClose>
        <Button type="submit" disabled={busy}>
          {busy ? 'Saving…' : 'Add location'}
        </Button>
      </ModalFooter>
    </fetcher.Form>
  );
}

export default function Locations({ loaderData }: Route.ComponentProps) {
  const { locations, businesses } = loaderData;
  return (
    <>
      <PageHeader
        description="The venues in your organisation."
        actions={<AddLocation businesses={businesses} />}
      />
      <SettingsTabs />
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
            <TableHead>Business</TableHead>
            <TableHead>Address</TableHead>
            <TableHead>Time zone</TableHead>
            <TableHead className="text-right">Day starts</TableHead>
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {locations.map((l) => (
            <TableRow key={l.id}>
              <TableCell className="font-medium">
                {l.name}
                {l.kind === 'head_office' ? (
                  <StatusPill tone="info" className="ml-1">
                    Head office
                  </StatusPill>
                ) : null}
              </TableCell>
              <TableCell>{l.businessName}</TableCell>
              <TableCell className="text-muted-foreground">
                {[l.addressLine1, l.city, l.postcode].filter(Boolean).join(', ') || '–'}
              </TableCell>
              <TableCell>{l.timezone}</TableCell>
              <TableCell className="text-right tabular-nums">
                {String(l.dayRolloverHour).padStart(2, '0')}:00
              </TableCell>
              <TableCell className="text-right">
                {l.kind === 'venue' ? (
                  <>
                    <Button asChild variant="ghost" size="sm">
                      <Link to={`/locations/${l.id}/labour`}>Labour rules</Link>
                    </Button>
                    <Button asChild variant="ghost" size="sm">
                      <Link to={`/locations/${l.id}/storefront`}>Storefront</Link>
                    </Button>
                    <Button asChild variant="ghost" size="sm">
                      <Link to={`/locations/${l.id}/bills`}>Waiters&rsquo; bills</Link>
                    </Button>
                  </>
                ) : null}
                <Sheet>
                  <SheetTrigger asChild>
                    <Button variant="ghost" size="sm" aria-label={`Edit ${l.name}`}>
                      <Pencil aria-hidden /> Edit
                    </Button>
                  </SheetTrigger>
                  <SheetContent title={`Edit ${l.name}`} description={l.businessName}>
                    <LocationForm location={l} />
                  </SheetContent>
                </Sheet>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </>
  );
}
