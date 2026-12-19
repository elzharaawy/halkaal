import { type RelayTablet, type RelayTabletCode } from '@tably/domain';
import {
  Button,
  Card,
  Input,
  Label,
  SegmentedControl,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { Monitor, Tablet } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { encode } from 'uqr';
import { countdown } from './format';

type Kind = RelayTabletCode['kind'];
const KIND_LABEL: Record<Kind, string> = { terminal: 'POS', kds: 'Kitchen screen' };

/** The QR code as squares in the text colour on the card (no hard-coded colours). */
function QrCode({ text, label }: { text: string; label: string }) {
  const { size, data } = encode(text, { border: 2 });
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      className="size-30 rounded-md bg-surface text-foreground"
      shapeRendering="crispEdges"
    >
      {data.flatMap((row, y) =>
        row.map((on, x) =>
          on ? (
            <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} fill="currentColor" />
          ) : null,
        ),
      )}
    </svg>
  );
}

function AddTablet({ onPaired }: { onPaired: () => void }) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<Kind>('terminal');
  const [code, setCode] = useState<RelayTabletCode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!code) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [code]);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/relay/tablet-codes', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), kind }),
      });
      const body = (await res.json()) as RelayTabletCode & { error?: { message: string } };
      if (!res.ok) throw new Error(body.error?.message ?? 'Could not make a code');
      setCode(body);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not make a code');
    } finally {
      setBusy(false);
    }
  };

  if (code) {
    const expired = Date.parse(code.expiresAt) <= now;
    return (
      <Card className="grid max-w-120 gap-2 p-3" aria-label="Pair a tablet">
        <h2 className="text-title font-semibold">
          Scan with {code.name} ({KIND_LABEL[code.kind]})
        </h2>
        <div className="flex items-center gap-3">
          <QrCode text={code.url} label={`QR code to pair ${code.name}`} />
          <div className="grid gap-1 text-body-lg">
            <p className="text-muted-foreground">Or open this address on the tablet:</p>
            <p className="break-all font-medium tabular-nums">{code.url.split('?')[0]}</p>
            <p className="text-muted-foreground">and enter the code</p>
            <p className="text-amount-lg font-bold tracking-widest tabular-nums" aria-label="Code">
              {code.code}
            </p>
            <p className="text-body text-muted-foreground">
              {expired
                ? 'This code has expired: make a new one.'
                : `Works once, for ${countdown(code.expiresAt, now)}. Pairing works without internet.`}
            </p>
          </div>
        </div>
        <div className="flex gap-1">
          <Button
            onClick={() => {
              setCode(null);
              setName('');
              onPaired();
            }}
          >
            Done
          </Button>
          {expired ? (
            <Button variant="secondary" onClick={() => void create()}>
              New code
            </Button>
          ) : null}
        </div>
      </Card>
    );
  }

  return (
    <Card className="grid max-w-120 gap-2 p-3" aria-label="Add a tablet">
      <div>
        <h2 className="text-title font-semibold">Add a tablet</h2>
        <p className="text-body-lg text-muted-foreground">
          Give it a name and a role, then scan the QR code with the tablet.
        </p>
      </div>
      <form
        className="grid gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) void create();
        }}
      >
        <div className="grid gap-0.5">
          <Label htmlFor="tablet-name">Name</Label>
          <Input
            id="tablet-name"
            value={name}
            maxLength={60}
            placeholder="Tablet 3 · Front"
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <SegmentedControl
          className="justify-self-start"
          label="Role"
          value={kind}
          onChange={setKind}
          options={[
            { value: 'terminal', label: 'POS' },
            { value: 'kds', label: 'Kitchen screen' },
          ]}
        />
        {error ? (
          <p role="alert" className="text-body text-danger">
            {error}
          </p>
        ) : null}
        <div>
          <Button type="submit" disabled={busy || !name.trim()}>
            Show QR code
          </Button>
        </div>
      </form>
    </Card>
  );
}

/** Relay console › Terminals: pair tablets by QR code (works offline) and see the ones it knows. */
export function Terminals() {
  const [tablets, setTablets] = useState<RelayTablet[] | null>(null);
  const load = useCallback(async () => {
    const res = await fetch('/relay/tablets');
    if (res.ok) setTablets(((await res.json()) as { tablets: RelayTablet[] }).tablets);
  }, []);
  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const t = setInterval(() => void load(), 5000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [load]);

  return (
    <>
      <h1 className="text-display font-semibold">Terminals</h1>
      <AddTablet onPaired={() => void load()} />
      <Card className="max-w-200 p-0" aria-label="Tablets and kitchen screens">
        <h2 className="px-3 pt-3 text-title-sm font-semibold">Tablets and kitchen screens</h2>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Paired</TableHead>
              <TableHead>Last seen</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(tablets ?? []).map((t) => (
              <TableRow key={t.id}>
                <TableCell>
                  <span className="flex items-center gap-1">
                    {t.kind === 'kds' ? (
                      <Monitor className="size-2" aria-hidden />
                    ) : (
                      <Tablet className="size-2" aria-hidden />
                    )}
                    {t.name}
                  </span>
                </TableCell>
                <TableCell>{KIND_LABEL[t.kind]}</TableCell>
                <TableCell>
                  <StatusPill tone={t.pairedOn === 'relay' ? 'info' : 'neutral'}>
                    {t.pairedOn === 'relay' ? 'On this Relay' : 'In HQ'}
                  </StatusPill>
                </TableCell>
                <TableCell className="text-muted-foreground">
                  {t.lastSeenAt
                    ? new Date(t.lastSeenAt).toLocaleTimeString('en-US', {
                        hour: 'numeric',
                        minute: '2-digit',
                      })
                    : '—'}
                </TableCell>
              </TableRow>
            ))}
            {tablets?.length === 0 ? (
              <TableRow>
                <TableCell colSpan={4} className="text-muted-foreground">
                  No tablets yet.
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </Card>
    </>
  );
}
