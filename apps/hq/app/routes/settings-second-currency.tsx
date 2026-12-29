import {
  formatMinor,
  isRateJump,
  OLD_RATE_MS,
  RATE_CHANGE_LABEL,
  RATE_STEPS,
  rateText,
  readRate,
  SECOND_CURRENCY,
  SECOND_CURRENCY_NAME,
  SECOND_CURRENCY_RELAY_VERSION,
  secondCurrencyInputSchema,
  secondLine,
  secondOf,
  type SecondCurrency,
} from '@tably/domain';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Modal,
  ModalContent,
  ModalFooter,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { useState } from 'react';
import { useFetcher } from 'react-router';
import {
  fail,
  Field,
  FormError,
  PageHeader,
  SettingsTabs,
  TextField,
  useViewer,
  type ActionResult,
} from '../components/bits';
import { useClock } from '../components/location-clock';
import { selectClass } from '../components/po-form';
import { apiOrThrow } from '../lib/api.server';
import { send, text } from '../lib/bank.server';
import { businessOf } from '../lib/customers.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/settings-second-currency';

export const meta: Route.MetaFunction = () => [{ title: 'Second currency · Tably HQ' }];
export const handle: PageHandle = { section: 'Settings', title: 'Second currency' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const { businessId } = await businessOf(request, context);
  return {
    now: await apiOrThrow<SecondCurrency>(context, `/businesses/${businessId}/second-currency`),
  };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const businessId = text(form, 'businessId');
  if (!/^[0-9a-f-]{36}$/.test(businessId)) return fail('Something went wrong');
  const path = `/businesses/${businessId}/second-currency`;
  if (text(form, 'intent') === 'rate') {
    const rateMilli = readRate(text(form, 'rate'));
    if (rateMilli === null) return fail('Type the rate as a number, like 571.5');
    const confirmJump = text(form, 'confirmJump') === 'yes';
    return send(context, `${path}/rate`, { rateMilli, confirmJump }, 'PUT');
  }
  const read = secondCurrencyInputSchema.safeParse({
    enabled: text(form, 'enabled') === 'yes',
    step: Number(text(form, 'step')),
  });
  return read.success ? send(context, path, read.data, 'PUT') : fail('Something went wrong');
}

/** The bill in the preview: $53.00 and its tax. */
const SAMPLE = { subtotal: 5300, tax: 470, total: 5770 };

/** Settings > Second currency (design `second-currency`): one line on printed bills, and never more than that. */
export default function SecondCurrencyPage({ loaderData }: Route.ComponentProps) {
  const { now } = loaderData;
  // Fresh fields for another business, and once a change was saved.
  return <Page key={`${now.businessId} ${now.history[0]?.at ?? ''}`} now={now} />;
}

function Page({ now }: { now: SecondCurrency }) {
  const clock = useClock();
  const viewer = useViewer();
  const manages = viewer.permissions.includes('business:manage') && !viewer.locationId;
  const save = useFetcher<ActionResult>();
  const settings = useFetcher<ActionResult>();
  const [typed, setTyped] = useState(now.rateMilli === null ? '' : rateText(now.rateMilli));
  const [step, setStep] = useState<SecondCurrency['step']>(now.step);
  const [asking, setAsking] = useState(false);
  const rateMilli = readRate(typed);
  const line = (milli: number | null) => {
    const s =
      milli === null
        ? null
        : secondOf(SAMPLE.total, { currency: SECOND_CURRENCY, rateMilli: milli, step }, false);
    return s ? secondLine(s) : '–';
  };
  const error = (f: typeof save) => (f.data && !f.data.ok ? f.data.error : null);
  const submitRate = (confirmJump: boolean) => {
    setAsking(false);
    void save.submit(
      {
        intent: 'rate',
        businessId: now.businessId,
        rate: typed,
        confirmJump: confirmJump ? 'yes' : '',
      },
      { method: 'post' },
    );
  };
  const submitSettings = (enabled: boolean, nextStep = step) =>
    void settings.submit(
      {
        intent: 'settings',
        businessId: now.businessId,
        enabled: enabled ? 'yes' : '',
        step: String(nextStep),
      },
      { method: 'post' },
    );
  const busy = save.state !== 'idle' || settings.state !== 'idle';
  return (
    <div className="grid gap-3">
      <div>
        <PageHeader description="One line under the total of a printed bill, for the guest to read. Money stays in dollars." />
        <SettingsTabs />
      </div>
      {now.old ? (
        <p role="status" className="rounded-md bg-warning-soft px-1.5 py-1 text-body">
          <b>Old rate.</b> It was typed more than {OLD_RATE_MS / 3_600_000} hours ago (
          {clock.dateTime(now.rateSetAt!)}). Type today’s rate, or the same one again if it is still
          right. Bills are printed with it until then.
        </p>
      ) : null}
      <div className="grid items-start gap-2 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="grid gap-2">
          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle>Rate</CardTitle>
              <StatusPill tone={now.enabled ? 'success' : 'neutral'}>
                {now.enabled ? 'On' : 'Off'}
              </StatusPill>
            </CardHeader>
            <CardContent>
              <form
                className="grid gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (rateMilli !== null && isRateJump(now.rateMilli, rateMilli)) setAsking(true);
                  else submitRate(false);
                }}
              >
                <div className="flex flex-wrap items-end gap-1.5">
                  <div className="min-w-0 flex-1">
                    <TextField
                      id="second-rate"
                      name="rate"
                      label="Somali shillings (SOS) for $1.00"
                      inputMode="decimal"
                      autoComplete="off"
                      maxLength={16}
                      required
                      value={typed}
                      onChange={(e) => setTyped(e.currentTarget.value)}
                    />
                  </div>
                  <Button type="submit" disabled={busy}>
                    Save rate
                  </Button>
                </div>
                <FormError message={error(save)} />
                <p className="text-body text-muted-foreground">
                  {now.rateSetAt
                    ? `Set ${clock.dateTime(now.rateSetAt)} by ${now.rateSetBy}. `
                    : 'No rate yet. '}
                  Bills already printed keep their own rate.
                </p>
              </form>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>On the bill</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-1.5">
              <div className="grid gap-2 sm:grid-cols-2">
                <Field label="Second currency" htmlFor="second-name">
                  <input
                    id="second-name"
                    className={selectClass}
                    value={SECOND_CURRENCY_NAME}
                    readOnly
                  />
                </Field>
                <Field label="Round to" htmlFor="second-step">
                  <select
                    id="second-step"
                    className={selectClass}
                    value={step}
                    disabled={!manages || busy}
                    onChange={(e) => {
                      const next = RATE_STEPS.find((s) => String(s) === e.currentTarget.value)!;
                      setStep(next);
                      submitSettings(now.enabled, next);
                    }}
                  >
                    {RATE_STEPS.map((s) => (
                      <option key={s} value={s}>
                        {s === 1 ? 'Whole shillings' : `${s.toLocaleString('en-US')} shillings`}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {manages ? (
                  <Button
                    type="button"
                    variant={now.enabled ? 'outline' : 'primary'}
                    disabled={busy || (!now.enabled && now.rateMilli === null)}
                    onClick={() => submitSettings(!now.enabled)}
                  >
                    {now.enabled ? 'Turn off' : 'Turn on'}
                  </Button>
                ) : null}
                <span className="text-body text-muted-foreground">
                  {!manages
                    ? 'Turning it on or off and the rounding are for people who may change the business.'
                    : now.enabled
                      ? 'Bills that were printed keep their line.'
                      : now.rateMilli === null
                        ? 'Save a rate first.'
                        : 'Printed bills have no second line.'}
                </span>
              </div>
              <FormError message={error(settings)} />
            </CardContent>
          </Card>
          {now.oldRelay.length ? (
            <p className="rounded-md bg-info-soft px-1.5 py-1 text-body">
              {now.oldRelay.join(', ')} {now.oldRelay.length === 1 ? 'prints' : 'print'} without
              this line until the Relay there has version {SECOND_CURRENCY_RELAY_VERSION}.
            </p>
          ) : null}
        </div>
        <Card>
          <CardHeader>
            <CardTitle>How it looks</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-0.5 text-body tabular-nums">
            {(
              [
                ['Subtotal', SAMPLE.subtotal],
                ['Tax 8.875%', SAMPLE.tax],
              ] as const
            ).map(([label, minor]) => (
              <div key={label} className="flex justify-between text-muted-foreground">
                <span>{label}</span>
                <span>{formatMinor(minor)}</span>
              </div>
            ))}
            <div className="flex justify-between border-t pt-0.5 text-title font-bold">
              <span>Total</span>
              <span>{formatMinor(SAMPLE.total)}</span>
            </div>
            <div className="text-right" data-testid="second-line">
              {line(rateMilli)}
            </div>
            <p className="pt-1 text-muted-foreground">
              A help for the guest only. Bills are paid in dollars, and the books, the reports and
              the drawer stay in dollars.
            </p>
          </CardContent>
        </Card>
      </div>
      <Card className="overflow-hidden">
        <CardHeader>
          <CardTitle>Every rate</CardTitle>
          <p className="text-body text-muted-foreground">Nothing here is ever changed.</p>
        </CardHeader>
        <Table aria-label="Every rate">
          <TableHeader>
            <TableRow>
              <TableHead>When</TableHead>
              <TableHead>Who</TableHead>
              <TableHead>What</TableHead>
              <TableHead className="text-right">Rate</TableHead>
              <TableHead className="text-right">Round to</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {now.history.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="py-4 text-center text-muted-foreground">
                  No rate was typed yet.
                </TableCell>
              </TableRow>
            ) : null}
            {now.history.map((h, n) => (
              <TableRow key={n}>
                <TableCell className="whitespace-nowrap">{clock.dateTime(h.at)}</TableCell>
                <TableCell>{h.byName}</TableCell>
                <TableCell>{h.what.map((w) => RATE_CHANGE_LABEL[w]).join(', ')}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {h.rateMilli === null ? '–' : rateText(h.rateMilli)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {h.step.toLocaleString('en-US')}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
      <Modal open={asking} onOpenChange={setAsking}>
        <ModalContent
          title={`Is ${rateMilli === null ? '' : rateText(rateMilli)} right?`}
          description={`The last rate was ${now.rateMilli === null ? '–' : rateText(now.rateMilli)}. This one is far from it.`}
        >
          <dl className="grid gap-1 text-body tabular-nums">
            {(
              [
                [`A bill of ${formatMinor(SAMPLE.total)} now`, line(now.rateMilli)],
                ['With this rate', line(rateMilli)],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="flex flex-wrap justify-between gap-x-2">
                <dt className="text-muted-foreground">{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <ModalFooter>
            <Button type="button" variant="outline" onClick={() => setAsking(false)}>
              Change it
            </Button>
            <Button type="button" onClick={() => submitRate(true)}>
              Yes, save {rateMilli === null ? '' : rateText(rateMilli)}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </div>
  );
}
