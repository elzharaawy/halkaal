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
import { Field, FormError, TextField, useViewer, type ActionResult } from './bits';
import { useClock } from './location-clock';
import { selectClass } from './po-form';

/** The bill in the preview: $53.00 and its tax. */
const SAMPLE = { subtotal: 5300, tax: 470, total: 5770 };

/**
 * The second currency on printed bills (design `second-currency`): one line, and never more than that. A part of Settings >
 * Taxes & currency that saves on its own: the rate with its button, on / off and the rounding at once. Saving one of them
 * leaves a rate typed and not saved where it is.
 */
export function SecondCurrencyPart({ now }: { now: SecondCurrency }) {
  const clock = useClock();
  const viewer = useViewer();
  const manages = viewer.permissions.includes('business:manage') && !viewer.locationId;
  const save = useFetcher<ActionResult>();
  const settings = useFetcher<ActionResult>();
  const saved = now.rateMilli === null ? '' : rateText(now.rateMilli);
  /** What somebody typed since the last rate was saved; null = the saved one is shown. */
  const [draft, setDraft] = useState<string | null>(null);
  const [seen, setSeen] = useState(save.data);
  if (save.data !== seen) {
    setSeen(save.data);
    if (save.data?.ok) setDraft(null);
  }
  const typed = draft ?? saved;
  const [asking, setAsking] = useState(false);
  // While a new rounding is on its way the page shows it already.
  const sentStep = settings.formData?.get('step');
  const step = RATE_STEPS.find((s) => String(s) === sentStep) ?? now.step;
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
        intent: 'second-currency',
        businessId: now.businessId,
        enabled: enabled ? 'yes' : '',
        step: String(nextStep),
      },
      { method: 'post' },
    );
  const busy = save.state !== 'idle' || settings.state !== 'idle';
  return (
    <section
      id="second-currency"
      aria-labelledby="second-currency-title"
      className="grid scroll-mt-10 grid-cols-1 gap-2"
    >
      <div>
        <h3 id="second-currency-title" className="text-title-sm font-semibold">
          Second currency
        </h3>
        <p className="text-body text-muted-foreground">
          One line under the total of a printed bill, for the guest to read. Money stays in dollars.
        </p>
      </div>
      {now.old ? (
        <p role="status" className="rounded-md bg-warning-soft px-1.5 py-1 text-body">
          <b>Old rate.</b> It was typed more than {OLD_RATE_MS / 3_600_000} hours ago (
          {clock.dateTime(now.rateSetAt!)}). Type today’s rate, or the same one again if it is still
          right. Bills are printed with it until then.
        </p>
      ) : null}
      <div className="grid grid-cols-1 items-start gap-2 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="grid grid-cols-1 gap-2">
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
                      onChange={(e) => setDraft(e.currentTarget.value)}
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
    </section>
  );
}
