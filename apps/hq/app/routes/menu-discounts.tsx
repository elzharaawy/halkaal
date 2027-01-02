import {
  discountValue,
  limitLabel,
  percentToPpm,
  ppmToPercent,
  type Discount,
  type DiscountKind,
  type DiscountList,
} from '@tably/domain';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Modal,
  ModalClose,
  ModalContent,
  ModalFooter,
  ModalTrigger,
  SegmentedControl,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useFetcher } from 'react-router';
import {
  fail,
  FormError,
  MenuTabs,
  PageHeader,
  TextField,
  useDialogState,
  type ActionResult,
} from '../components/bits';
import { apiOrThrow } from '../lib/api.server';
import { send, text } from '../lib/bank.server';
import { loadMenuContext } from '../lib/menu.server';
import { parseMajor, toMajor } from '../lib/money';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/menu-discounts';

export const meta: Route.MetaFunction = () => [{ title: 'Discounts · Tably HQ' }];
export const handle: PageHandle = { section: 'Menus', title: 'Discounts' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const { menu, businessId, businessName } = await loadMenuContext(request, context);
  const { discounts, limit } = await apiOrThrow<DiscountList>(
    context,
    `/businesses/${businessId}/discounts`,
  );
  return {
    businessId,
    businessName,
    discounts,
    limit,
    alcohol: menu.categories.filter((c) => c.isActive && c.isAlcohol).map((c) => c.name),
  };
}

/** "10" or "12.5" as parts per million, or null. */
const percent = (raw: string) =>
  /^\d{1,2}(\.\d{1,2})?$/.test(raw) ? percentToPpm(Number(raw)) : null;

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const id = text(form, 'id');
  if (!/^[0-9a-f-]{36}$/.test(id)) return fail('Something went wrong');
  if (text(form, 'intent') === 'limit') {
    const ppm = percent(text(form, 'percent'));
    const maxMinor = parseMajor(text(form, 'max'));
    if (ppm === null) return fail('Type a % below 100, like 10');
    if (maxMinor === null || maxMinor < 0) return fail('Type an amount, like 10.00');
    return send(context, `/businesses/${id}/discount-limit`, { ppm, maxMinor }, 'PUT');
  }
  const kind: DiscountKind = text(form, 'kind') === 'amount' ? 'amount' : 'percent';
  const value = kind === 'percent' ? percent(text(form, 'value')) : parseMajor(text(form, 'value'));
  if (!value || value < 0)
    return fail(
      kind === 'percent'
        ? 'Type a % below 100, like 10. To give everything, staff use Give free'
        : 'Type an amount, like 2.00',
    );
  const body = {
    name: text(form, 'name'),
    kind,
    value,
    includesAlcohol: form.get('includesAlcohol') === 'on',
  };
  switch (text(form, 'intent')) {
    case 'add':
      return send(context, `/businesses/${id}/discounts`, body);
    case 'edit':
      return send(
        context,
        `/discounts/${id}`,
        { ...body, isActive: form.get('isActive') === 'on' },
        'PUT',
      );
    default:
      return fail('Something went wrong');
  }
}

/** What a % or an amount is typed as. */
const typed = (d: Pick<Discount, 'kind' | 'value'>) =>
  d.kind === 'percent' ? String(ppmToPercent(d.value)) : toMajor(d.value);

function DiscountDialog({ businessId, discount }: { businessId: string; discount?: Discount }) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const [kind, setKind] = useState<DiscountKind>(discount?.kind ?? 'percent');
  const id = discount ? `discount-${discount.id}` : 'new-discount';
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        {discount ? (
          <Button size="sm" variant="ghost" aria-label={`Edit ${discount.name}`}>
            <Pencil aria-hidden />
          </Button>
        ) : (
          <Button>
            <Plus aria-hidden /> Add discount
          </Button>
        )}
      </ModalTrigger>
      <ModalContent
        title={discount ? discount.name : 'Add a discount'}
        description={
          discount
            ? 'Bills it was already given on keep it as it was.'
            : 'Staff choose it from the list on the terminal.'
        }
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value={discount ? 'edit' : 'add'} />
          <input type="hidden" name="id" value={discount?.id ?? businessId} />
          <input type="hidden" name="kind" value={kind} />
          <TextField
            id={`${id}-name`}
            name="name"
            label="Name"
            hint="Guests read it on the receipt."
            defaultValue={discount?.name}
            maxLength={40}
            required
          />
          <SegmentedControl
            label="Kind"
            value={kind}
            onChange={setKind}
            options={[
              { value: 'percent', label: '% off' },
              { value: 'amount', label: '$ off' },
            ]}
          />
          <TextField
            key={kind}
            id={`${id}-value`}
            name="value"
            label={kind === 'percent' ? 'How much, in %' : 'How much, in $'}
            inputMode="decimal"
            defaultValue={discount && discount.kind === kind ? typed(discount) : ''}
            required
          />
          <label className="flex items-start gap-1 text-body">
            <input
              type="checkbox"
              name="includesAlcohol"
              defaultChecked={discount?.includesAlcohol ?? false}
              className="mt-0.25 size-2 accent-primary"
            />
            <span>
              Also counts for alcohol
              <span className="block text-body-sm text-muted-foreground">
                Some states restrict discounts on alcohol. Check yours before turning this on.
              </span>
            </span>
          </label>
          {discount ? (
            <label className="flex items-center gap-1 text-body">
              <input
                type="checkbox"
                name="isActive"
                defaultChecked={discount.isActive}
                className="size-2 accent-primary"
              />
              On the terminal
            </label>
          ) : null}
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={fetcher.state !== 'idle'}>
              {discount ? 'Save' : 'Add discount'}
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

function LimitCard({ businessId, limit }: { businessId: string; limit: DiscountList['limit'] }) {
  const fetcher = useFetcher<typeof action>();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Staff limit</CardTitle>
        <p className="text-body text-muted-foreground">
          What staff may take off a bill without a manager&rsquo;s PIN. All their discounts on one
          bill count together.
        </p>
      </CardHeader>
      <CardContent>
        <fetcher.Form method="post" className="grid gap-2" aria-label="Staff limit">
          <input type="hidden" name="intent" value="limit" />
          <input type="hidden" name="id" value={businessId} />
          <div className="grid grid-cols-2 gap-2">
            <TextField
              id="limit-percent"
              name="percent"
              label="Up to %"
              inputMode="decimal"
              defaultValue={String(ppmToPercent(limit.ppm))}
              required
            />
            <TextField
              id="limit-max"
              name="max"
              label="At most $"
              inputMode="decimal"
              defaultValue={toMajor(limit.maxMinor)}
              required
            />
          </div>
          <div className="flex items-center gap-1">
            <Button type="submit" variant="outline" disabled={fetcher.state !== 'idle'}>
              Save limit
            </Button>
            {fetcher.data?.ok && fetcher.state === 'idle' ? (
              <StatusPill tone="success">Saved</StatusPill>
            ) : null}
          </div>
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
        </fetcher.Form>
      </CardContent>
    </Card>
  );
}

/** Menus > Discounts: what staff can choose on the terminal, and how much without a manager. */
export default function DiscountsPage({ loaderData }: Route.ComponentProps) {
  const { businessId, businessName, discounts, limit, alcohol } = loaderData;
  return (
    <>
      <PageHeader
        description={`Staff discounts for ${businessName}. They come off before tax.`}
        actions={<DiscountDialog businessId={businessId} />}
      />
      <MenuTabs />
      <div className="grid items-start gap-2 lg:grid-cols-[minmax(0,1fr)_372px]">
        <Card className="overflow-hidden p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Discount</TableHead>
                <TableHead className="text-right">Off</TableHead>
                <TableHead>Alcohol</TableHead>
                <TableHead>Who can give it</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>
                  <span className="sr-only">Edit</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {discounts.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="py-4 text-center text-muted-foreground">
                    No discounts yet. Until you add one, only a manager can give one, by hand.
                  </TableCell>
                </TableRow>
              ) : null}
              {discounts.map((d) => (
                <TableRow key={d.id} className={d.isActive ? undefined : 'text-muted-foreground'}>
                  <TableCell className="font-medium">{d.name}</TableCell>
                  <TableCell className="text-right tabular-nums">{discountValue(d)}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    {d.includesAlcohol ? 'Included' : 'Left out'}
                  </TableCell>
                  <TableCell>
                    {(d.kind === 'percent' ? d.value > limit.ppm : d.value > limit.maxMinor)
                      ? 'Needs a manager'
                      : 'Staff, within the limit'}
                  </TableCell>
                  <TableCell>
                    <StatusPill tone={d.isActive ? 'success' : 'neutral'}>
                      {d.isActive ? 'On' : 'Ended'}
                    </StatusPill>
                  </TableCell>
                  <TableCell className="text-right">
                    <DiscountDialog
                      key={`${d.name}-${d.kind}-${d.value}-${d.includesAlcohol}-${d.isActive}`}
                      businessId={businessId}
                      discount={d}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
        <div className="grid gap-2">
          <LimitCard key={limitLabel(limit)} businessId={businessId} limit={limit} />
          <Card>
            <CardHeader>
              <CardTitle>Good to know</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-1 text-body text-muted-foreground">
              <p>
                Only use these for discounts you pay for yourself. If someone else pays you back,
                like a maker&rsquo;s coupon, sales tax is usually due on the full price. Ask your
                accountant.
              </p>
              <p>
                {alcohol.length
                  ? `Counted as alcohol: ${alcohol.join(', ')}. `
                  : 'No category is marked as alcohol yet, so discounts count for everything. '}
                <Link to="/menu/setup" className="text-primary hover:underline">
                  Change it under Categories &amp; tax
                </Link>
              </p>
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  );
}
