import { relaySoftwareViewSchema, type RelaySoftwareView, type RelayStatus } from '@tably/domain';
import { Button, Card, StatusPill, cn } from '@tably/ui';
import { RefreshCw } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { dateTime, size, uptime } from './format';
import { usePoll } from './poll';

const WAITS = {
  drawer: 'the cash drawer to be counted and closed',
  outbox: 'every change to reach the cloud',
} as const;

/** What the automatic updates are doing, in one line and a sentence. */
function updateState(s: RelaySoftwareView): {
  tone: 'success' | 'warning' | 'info' | 'neutral';
  label: string;
  text: string;
} {
  if (!s.autoUpdates)
    return {
      tone: 'neutral',
      label: 'Off',
      text: 'This copy of the Relay does not update itself. Install a newer one with its setup file.',
    };
  if (s.staged)
    return {
      tone: 'info',
      label: `${s.staged} is ready`,
      text: s.waitingFor.length
        ? `It is downloaded and checked. It installs by itself and waits for ${s.waitingFor.map((w) => WAITS[w]).join(' and ')}.`
        : 'It is downloaded and checked. It installs by itself within a minute; the Relay restarts for a few seconds.',
    };
  if (s.error)
    return {
      tone: 'warning',
      label: 'Last check failed',
      text: `Tably could not be asked for updates (${s.error}). The Relay keeps working and asks again by itself.`,
    };
  return {
    tone: 'success',
    label: 'Up to date',
    text: s.lastCheckAt
      ? 'New versions download by themselves and install when the drawer is closed.'
      : 'It has not asked for updates since it started; it does so within a minute of starting.',
  };
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-2 border-t py-1 text-body-lg">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-right tabular-nums">{children}</dd>
    </div>
  );
}

/** Relay console › Software: the version that runs here and its automatic updates. */
export function Software({ status }: { status: RelayStatus }) {
  const { data, reload } = usePoll('/relay/software', relaySoftwareViewSchema, 5000);
  const [busy, setBusy] = useState(false);
  const check = async () => {
    setBusy(true);
    try {
      await fetch('/relay/software/check', { method: 'POST' });
    } finally {
      setBusy(false);
      reload();
    }
  };
  const state = data ? updateState(data) : null;
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <h1 className="flex-1 text-display font-semibold">Software</h1>
        {data?.autoUpdates ? (
          <Button onClick={() => void check()} disabled={busy}>
            <RefreshCw className={cn(busy && 'animate-spin')} aria-hidden />
            {busy ? 'Checking…' : 'Check for updates'}
          </Button>
        ) : null}
      </div>
      {!data || !state ? (
        <p className="text-body-lg text-muted-foreground">Loading…</p>
      ) : (
        <div className="grid items-start gap-3 xl:grid-cols-2">
          <Card className="grid gap-1.5 p-3" role="region" aria-label="Updates">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <h2 className="text-title-sm font-semibold">Updates</h2>
              <StatusPill tone={state.tone}>{state.label}</StatusPill>
            </div>
            <p className="text-body-lg">{state.text}</p>
            <dl>
              <Fact label="Last check">
                {data.lastCheckAt ? dateTime(data.lastCheckAt) : 'Not yet'}
              </Fact>
              <Fact label="Goes back to, if an update fails">
                {data.previous ?? 'The version from the setup file'}
              </Fact>
              {data.failed.length ? (
                <Fact label="Failed here, not installed again">{data.failed.join(', ')}</Fact>
              ) : null}
            </dl>
          </Card>
          <Card className="grid gap-1.5 p-3" role="region" aria-label="This Relay">
            <h2 className="text-title-sm font-semibold">This Relay</h2>
            <dl>
              <Fact label="Version">{data.version}</Fact>
              <Fact label="Running">
                {uptime(status.uptimeSeconds).replace(/^up /, '')}, since {dateTime(data.startedAt)}
              </Fact>
              <Fact label="Address for tablets">{status.baseUrl}</Fact>
              <Fact label="Security certificate">
                {!status.https.on
                  ? 'Off (development)'
                  : status.https.notAfter
                    ? `Valid until ${dateTime(status.https.notAfter)}`
                    : 'Waiting for Tably cloud'}
              </Fact>
              <Fact label="Data on this PC">
                {data.databaseBytes === null ? '—' : size(data.databaseBytes)}
              </Fact>
              <Fact label="Node.js">{data.node}</Fact>
            </dl>
          </Card>
        </div>
      )}
    </>
  );
}
