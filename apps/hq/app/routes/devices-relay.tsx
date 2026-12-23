import {
  RELAY_CODE_ALPHABET,
  RELAY_CODE_LENGTH,
  type ClaimedRelay,
  type Device,
  type Location,
  type RelayLeftBehind,
} from '@tably/domain';
import {
  Button,
  Card,
  cn,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@tably/ui';
import { AlertTriangle, Check, QrCode, ShieldCheck } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, useFetcher } from 'react-router';
import { Field, FormError, TextField, fail, type ActionResult } from '../components/bits';
import { api, apiOrThrow } from '../lib/api.server';
import { formatMoney } from '../lib/money';
import { readLocationId } from '../lib/session.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/devices-relay';

export const meta: Route.MetaFunction = () => [{ title: 'Pair a Relay · Tably HQ' }];

export const handle: PageHandle = { section: 'Devices', title: 'Pair a Relay' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const [locs, devices, saved] = await Promise.all([
    apiOrThrow<{ locations: Location[] }>(context, '/locations'),
    apiOrThrow<{ devices: Device[] }>(context, '/devices'),
    readLocationId(request),
  ]);
  // A head office has no tablets, screens or Relay.
  const venues = locs.locations.filter((l) => l.kind === 'venue');
  const currentLocationId = venues.some((l) => l.id === saved) ? saved : (venues[0]?.id ?? null);
  // Locations that already have a Relay (pairing another one replaces it), and what that would leave behind.
  const withRelay = devices.devices
    .filter((d) => d.kind === 'relay' && !d.revokedAt)
    .map((d) => d.locationId);
  const current: Record<string, RelayLeftBehind> = {};
  // The selected location is asked too, Relay or not: outside the plan the API refuses, and HQ shows the upgrade page.
  for (const id of new Set([...(currentLocationId ? [currentLocationId] : []), ...withRelay])) {
    const { relay } = await apiOrThrow<{ relay: RelayLeftBehind | null }>(
      context,
      `/locations/${id}/relay`,
    );
    if (relay) current[id] = relay;
  }
  return { locations: venues, currentLocationId, withRelay, current };
}

export type PairRelayResult =
  ActionResult | { ok: true; claimed: ClaimedRelay } | { ok: false; error: string; code: string };

export async function action({ request, context }: Route.ActionArgs): Promise<PairRelayResult> {
  const form = await request.formData();
  const field = (key: string) => String(form.get(key) ?? '').trim();
  const result = await api<ClaimedRelay>(context, `/locations/${field('locationId')}/relays`, {
    method: 'POST',
    body: {
      code: field('code'),
      name: field('name') || 'Relay',
      replace: field('replace') === 'on',
    },
  });
  if (result.ok) return { ok: true, claimed: result.data };
  return result.error
    ? { ok: false, error: result.error.message, code: result.error.code }
    : fail('Could not pair the Relay');
}

const STEPS = ['Choose location', 'Install the Relay', 'Enter pairing code', 'Add tablets'];

function Stepper({ step }: { step: number }) {
  return (
    <ol className="flex flex-wrap items-center gap-1.5" aria-label="Steps">
      {STEPS.map((label, i) => {
        const done = i < step;
        const current = i === step;
        return (
          <li
            key={label}
            className="flex items-center gap-1.5"
            aria-current={current ? 'step' : undefined}
          >
            <span
              className={cn(
                'flex size-4.5 items-center justify-center rounded-full text-body-lg font-semibold',
                done && 'bg-primary text-on-primary',
                current && 'bg-primary-soft text-primary',
                !done && !current && 'bg-muted text-muted-foreground',
              )}
            >
              {done ? <Check className="size-2" aria-label="Done" /> : i + 1}
            </span>
            <span
              className={cn(
                'text-title-sm',
                !done && !current ? 'text-muted-foreground' : 'font-semibold',
              )}
            >
              {label}
            </span>
            {i < STEPS.length - 1 ? (
              <span
                aria-hidden
                className={cn('h-0.25 w-6', i < step ? 'bg-primary' : 'bg-border')}
              />
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

/** Six boxes for the code the Relay shows: typing moves on, Backspace moves back, paste fills all. */
function CodeInput({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const clean = (s: string) =>
    s
      .toUpperCase()
      .split('')
      .filter((c) => RELAY_CODE_ALPHABET.includes(c));
  const put = (from: number, chars: string[]) => {
    const next = [...value];
    chars.slice(0, RELAY_CODE_LENGTH - from).forEach((c, i) => (next[from + i] = c));
    onChange(next);
    refs.current[Math.min(from + chars.length, RELAY_CODE_LENGTH - 1)]?.focus();
  };
  return (
    <div className="flex gap-1.5" role="group" aria-label="Pairing code">
      {value.map((ch, i) => (
        <input
          key={i}
          ref={(el) => {
            refs.current[i] = el;
          }}
          aria-label={`Character ${i + 1}`}
          value={ch}
          maxLength={RELAY_CODE_LENGTH}
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          autoFocus={i === 0}
          onChange={(e) => {
            const chars = clean(e.target.value.replace(ch, '') || e.target.value);
            if (chars.length) put(i, chars);
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Backspace') return;
            e.preventDefault();
            const next = [...value];
            if (next[i]) next[i] = '';
            else if (i > 0) {
              next[i - 1] = '';
              refs.current[i - 1]?.focus();
            }
            onChange(next);
          }}
          onPaste={(e) => {
            e.preventDefault();
            put(i, clean(e.clipboardData.getData('text')));
          }}
          className="h-8 w-6.5 rounded-lg border-2 bg-surface text-center text-amount-lg font-bold uppercase focus-visible:border-primary focus-visible:outline-none"
        />
      ))}
    </div>
  );
}

function CheckRow({ ok, label, value }: { ok: boolean | 'warn'; label: string; value: string }) {
  return (
    <div className="flex items-center gap-1 text-body-lg">
      {ok === 'warn' ? (
        <AlertTriangle className="size-2.5 text-warning" aria-label="Advice" />
      ) : ok ? (
        <Check className="size-2.5 text-success" aria-label="Passed" />
      ) : (
        <span className="size-2.5" aria-hidden />
      )}
      <span className="flex-1">{label}</span>
      <span className="tabular-nums text-muted-foreground">{value}</span>
    </div>
  );
}

const at = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });

/**
 * What a forced replacement leaves on the old Relay (plan §8.5), as the cloud last heard from it. Its changes from
 * before the replacement still count when it next goes online; later ones wait in Sync issues.
 */
function LeftBehind({ relay, replaced = false }: { relay: RelayLeftBehind; replaced?: boolean }) {
  const queued = relay.queuedEvents;
  const nothing = queued === 0 && !relay.openShift;
  return (
    <div
      role="region"
      aria-label={replaced ? 'Left on the old Relay' : 'Replacing leaves behind'}
      className={cn(
        'flex gap-1.5 rounded-lg p-2 text-body-lg',
        nothing ? 'bg-muted' : 'bg-warning-soft',
      )}
    >
      <AlertTriangle
        className={cn('size-2.5 shrink-0', nothing ? 'text-muted-foreground' : 'text-warning')}
        aria-hidden
      />
      <div className="grid gap-0.5">
        <p className="font-semibold">
          {replaced ? `Left on ${relay.name}` : `${relay.name} still holds`}
        </p>
        <ul className="grid gap-0.5">
          <li>
            {queued === 0
              ? 'No unsent changes'
              : `${queued} unsent ${queued === 1 ? 'change' : 'changes'}`}
            {relay.lastSyncAt
              ? ` at its last sync (${at(relay.lastSyncAt)})`
              : ' (it never synced)'}
          </li>
          {relay.openShift ? (
            <li>
              An open cash drawer: opened {at(relay.openShift.openedAt)} by{' '}
              {relay.openShift.openedByName}, float {formatMoney(relay.openShift.openingFloatMinor)}
            </li>
          ) : null}
        </ul>
        {nothing ? null : (
          <p className="text-muted-foreground">
            Turn the old Relay on and connected once: its changes from before the replacement are
            still taken, and anything it does after waits in Sync issues. The new Relay takes over
            the open drawer and open orders as of the old one&apos;s last sync.
          </p>
        )}
      </div>
    </div>
  );
}

export default function PairRelay({ loaderData }: Route.ComponentProps) {
  const { locations, currentLocationId, withRelay, current } = loaderData;
  const [step, setStep] = useState(0);
  const [locationId, setLocationId] = useState(currentLocationId ?? '');
  const [code, setCode] = useState<string[]>(Array(RELAY_CODE_LENGTH).fill(''));
  const fetcher = useFetcher<PairRelayResult>();
  const data = fetcher.data;
  const claimed = data && data.ok && 'claimed' in data ? data.claimed : null;
  const shownStep = claimed ? 3 : step;
  const location = locations.find((l) => l.id === locationId);
  const hasRelay = withRelay.includes(locationId);
  const busy = fetcher.state !== 'idle';
  const full = code.every((c) => c !== '');

  return (
    <>
      <Stepper step={shownStep} />
      <div className="grid items-start gap-2.5 lg:grid-cols-[minmax(0,1fr)_26rem]">
        <Card className="grid gap-2.5 p-3">
          {shownStep === 0 ? (
            <>
              <h2 className="text-title font-semibold">Which location is this Relay for?</h2>
              <p className="text-body-lg text-muted-foreground">
                A Relay runs one location&apos;s tablets and kitchen screens on its local network,
                with or without internet.
              </p>
              <Field label="Location" htmlFor="relay-location">
                <Select value={locationId} onValueChange={setLocationId}>
                  <SelectTrigger id="relay-location" className="max-w-50">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {locations.map((l) => (
                      <SelectItem key={l.id} value={l.id}>
                        {l.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <div className="flex justify-end gap-1">
                <Button variant="ghost" asChild>
                  <Link to="/devices">Cancel</Link>
                </Button>
                <Button disabled={!location} onClick={() => setStep(1)}>
                  Next
                </Button>
              </div>
            </>
          ) : null}

          {shownStep === 1 ? (
            <>
              <h2 className="text-title font-semibold">Install the Relay</h2>
              <ol className="grid list-decimal gap-1 pl-3 text-body-lg">
                <li>Use a PC that stays on at {location?.name}, near the router.</li>
                <li>Connect it to the venue router by cable (not Wi-Fi).</li>
                <li>
                  Install and start Tably Relay. It opens its console and shows a 6-character code.
                </li>
              </ol>
              <div className="flex justify-end gap-1">
                <Button variant="ghost" onClick={() => setStep(0)}>
                  Back
                </Button>
                <Button onClick={() => setStep(2)}>The Relay shows a code</Button>
              </div>
            </>
          ) : null}

          {shownStep === 2 ? (
            <fetcher.Form method="post" className="grid gap-2.5">
              <h2 className="text-title font-semibold">Enter the code shown on the Relay</h2>
              <p className="max-w-150 text-body-lg text-muted-foreground">
                Power on the Relay box at {location?.name} and connect it to the venue router by
                cable. Its screen, or the label on the bottom, shows a 6-character code. The code
                expires after 10 minutes.
              </p>
              <input type="hidden" name="locationId" value={locationId} />
              <input type="hidden" name="code" value={code.join('')} />
              <CodeInput value={code} onChange={setCode} />
              <TextField
                id="relay-name"
                name="name"
                label="Name"
                defaultValue="Relay"
                className="max-w-50"
              />
              {hasRelay ? (
                <div className="grid gap-1">
                  <label className="flex items-center gap-1 text-body-lg">
                    <input type="checkbox" name="replace" className="size-2 accent-primary" />
                    {location?.name} already has a Relay: replace it (the old one stops working)
                  </label>
                  {current[locationId] ? <LeftBehind relay={current[locationId]} /> : null}
                </div>
              ) : null}
              <div className="flex items-center gap-1.5 rounded-lg bg-info-soft p-2 text-body-lg">
                <ShieldCheck className="size-2.5 shrink-0 text-info" aria-hidden />
                Pairing creates a device certificate for this location. Tablets then trust the Relay
                on the local network, even without internet.
              </div>
              <FormError message={data && !data.ok ? data.error : null} />
              <div className="flex justify-end gap-1">
                <Button variant="ghost" type="button" onClick={() => setStep(1)}>
                  Back
                </Button>
                <Button type="submit" disabled={!full || busy}>
                  {busy ? 'Pairing…' : 'Pair Relay'}
                </Button>
              </div>
            </fetcher.Form>
          ) : null}

          {shownStep === 3 && claimed ? (
            <>
              <h2 className="text-title font-semibold">
                {claimed.device.name} is paired with {location?.name}
              </h2>
              <p className="text-body-lg text-muted-foreground">
                The Relay picks up its certificate within a few seconds and shows the overview on
                its console. Next, add the tablets and kitchen screens from the Relay screen.
              </p>
              {claimed.replaced ? <LeftBehind relay={claimed.replaced} replaced /> : null}
              <div className="flex justify-end gap-1">
                <Button asChild>
                  <Link to="/devices">Done</Link>
                </Button>
              </div>
            </>
          ) : null}
        </Card>

        <div className="grid gap-2.5">
          <Card className="grid gap-1.5 p-3">
            <h2 className="text-title-sm font-semibold">Then add tablets</h2>
            <div className="flex items-center gap-2">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border">
                <QrCode className="size-6" aria-hidden />
              </span>
              <p className="text-body-lg text-muted-foreground">
                Open Tably on each tablet and scan this code from the Relay screen. Each tablet gets
                a name and a role: POS or Kitchen.
              </p>
            </div>
          </Card>
          <Card className="grid gap-1 p-3" role="region" aria-label="Network check">
            <h2 className="text-title-sm font-semibold">Network check</h2>
            {claimed ? (
              <>
                <CheckRow
                  ok={claimed.network.lanAddresses.length > 0}
                  label="Relay reachable on LAN"
                  value={claimed.network.lanAddresses[0] ?? 'No address'}
                />
                <CheckRow
                  ok={claimed.network.latencyMs !== null}
                  label="Internet to Tably cloud"
                  value={
                    claimed.network.latencyMs !== null
                      ? `${claimed.network.latencyMs} ms`
                      : 'Failed'
                  }
                />
                <CheckRow
                  ok="warn"
                  label="Static IP recommended"
                  value="Reserve it in the router"
                />
              </>
            ) : (
              <p className="text-body-lg text-muted-foreground">
                The Relay reports its network when you enter its code.
              </p>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
