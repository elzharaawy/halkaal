import {
  printerNeedsAttention,
  relayPrintersSchema,
  type PrintQueued,
  type RelayPrinter,
  type RelayPrinters,
} from '@tably/domain';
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
  cn,
} from '@tably/ui';
import { Pencil, Printer, RotateCcw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { clock } from './format';

/** The status pill of a printer (design: Online, Check). */
export function PrinterPill({ printer }: { printer: RelayPrinter }) {
  if (printer.state === 'offline') return <StatusPill tone="danger">Offline</StatusPill>;
  if (printer.state === 'unknown') return <StatusPill>Checking</StatusPill>;
  if (printerNeedsAttention(printer)) return <StatusPill tone="warning">Check</StatusPill>;
  return <StatusPill tone="success">Online</StatusPill>;
}

/** What to show next to a printer: its paper, or the jobs it holds. */
export function printerDetail(p: RelayPrinter): string {
  if (p.failed > 0 && p.state === 'ready') return `${p.failed} not printed`;
  if (p.waiting > 0 && p.state !== 'ready') return `${p.detail} · ${p.waiting} waiting`;
  return p.detail;
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: init?.body ? { 'content-type': 'application/json' } : undefined,
  });
  if (res.status === 204) return undefined as T;
  const body = (await res.json()) as T & { error?: { message: string } };
  if (!res.ok) throw new Error(body.error?.message ?? 'The Relay refused it');
  return body;
}

/** Test print on every printer (Overview) or one (Printing page). */
export function useTestPrint() {
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = useCallback(async (printerId?: string) => {
    setBusy(true);
    try {
      const r = await call<PrintQueued>(
        printerId ? `/relay/printers/${printerId}/test` : '/relay/printers/test',
        { method: 'POST' },
      );
      setMessage({ ok: true, text: `Test page sent to ${r.printers.join(', ')}.` });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : 'Could not print' });
    } finally {
      setBusy(false);
    }
  }, []);
  return { run, busy, message };
}

export function PrintMessage({ message }: { message: { ok: boolean; text: string } | null }) {
  if (!message) return null;
  return (
    <p
      role="status"
      className={cn(
        'rounded-lg p-2 text-body-lg',
        message.ok ? 'bg-success-soft text-success' : 'bg-danger-soft text-danger',
      )}
    >
      {message.text}
    </p>
  );
}

function usePrinters() {
  const [data, setData] = useState<RelayPrinters | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const res = await fetch('/relay/printers');
        if (res.ok && live) setData(relayPrintersSchema.parse(await res.json()));
      } catch {
        // The status poll shows when the Relay is not answering.
      }
      if (live) timer = setTimeout(() => void load(), 3000);
    };
    void load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [tick]);
  return { data, reload: useCallback(() => setTick((n) => n + 1), []) };
}

type Form = {
  name: string;
  host: string;
  port: string;
  columns: '48' | '32';
  receipts: boolean;
  stationIds: string[];
};
const EMPTY: Form = {
  name: '',
  host: '',
  port: '9100',
  columns: '48',
  receipts: false,
  stationIds: [],
};

function PrinterForm({
  stations,
  editing,
  onDone,
}: {
  stations: RelayPrinters['stations'];
  editing: RelayPrinter | null;
  onDone: () => void;
}) {
  const [form, setForm] = useState<Form>(() =>
    editing
      ? {
          name: editing.name,
          host: editing.host,
          port: String(editing.port),
          columns: editing.columns === 32 ? '32' : '48',
          receipts: editing.receipts,
          stationIds: editing.stationIds,
        }
      : EMPTY,
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  const toggle = (id: string) =>
    set({
      stationIds: form.stationIds.includes(id)
        ? form.stationIds.filter((s) => s !== id)
        : [...form.stationIds, id],
    });

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const body = JSON.stringify({
        name: form.name.trim(),
        host: form.host.trim(),
        port: Number(form.port),
        columns: Number(form.columns),
        receipts: form.receipts,
        stationIds: form.stationIds,
      });
      await call(editing ? `/relay/printers/${editing.id}` : '/relay/printers', {
        method: editing ? 'PATCH' : 'POST',
        body,
      });
      setForm(EMPTY);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the printer');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="grid max-w-120 gap-2 p-3" aria-labelledby="printer-form">
      <div>
        <h2 id="printer-form" className="text-title font-semibold">
          {editing ? `Edit ${editing.name}` : 'Add a printer'}
        </h2>
        <p className="text-body text-muted-foreground">
          A network receipt printer (ESC/POS) on this venue&apos;s network. Give it a fixed address
          on the router so it keeps it.
        </p>
      </div>
      <div className="grid gap-0.5">
        <Label htmlFor="printer-name">Name</Label>
        <Input
          id="printer-name"
          value={form.name}
          placeholder="Kitchen printer"
          onChange={(e) => set({ name: e.target.value })}
        />
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)_96px] gap-1.5">
        <div className="grid gap-0.5">
          <Label htmlFor="printer-host">Address</Label>
          <Input
            id="printer-host"
            value={form.host}
            placeholder="192.168.1.50"
            onChange={(e) => set({ host: e.target.value })}
          />
        </div>
        <div className="grid gap-0.5">
          <Label htmlFor="printer-port">Port</Label>
          <Input
            id="printer-port"
            inputMode="numeric"
            value={form.port}
            onChange={(e) => set({ port: e.target.value.replace(/\D/g, '') })}
          />
        </div>
      </div>
      <div className="grid gap-0.5">
        <span className="text-body font-medium">Paper</span>
        <SegmentedControl
          className="justify-self-start"
          label="Paper width"
          value={form.columns}
          onChange={(v) => set({ columns: v })}
          options={[
            { value: '48', label: '80 mm' },
            { value: '32', label: '58 mm' },
          ]}
        />
      </div>
      <fieldset className="grid gap-1">
        <legend className="mb-0.5 text-body font-medium">Prints</legend>
        <label className="flex items-center gap-1 text-body-lg">
          <input
            type="checkbox"
            className="size-2 accent-primary"
            checked={form.receipts}
            onChange={(e) => set({ receipts: e.target.checked })}
          />
          Receipts (the terminals&apos; Print button)
        </label>
        {stations.map((s) => (
          <label key={s.id} className="flex items-center gap-1 text-body-lg">
            <input
              type="checkbox"
              className="size-2 accent-primary"
              checked={form.stationIds.includes(s.id)}
              onChange={() => toggle(s.id)}
            />
            Kitchen tickets: {s.name}
          </label>
        ))}
      </fieldset>
      {error ? (
        <p role="alert" className="text-body text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex gap-1">
        <Button onClick={() => void save()} disabled={busy || !form.name.trim() || !form.host}>
          {editing ? 'Save' : 'Add printer'}
        </Button>
        {editing ? (
          <Button variant="outline" onClick={onDone}>
            Cancel
          </Button>
        ) : null}
      </div>
    </Card>
  );
}

/** Printing page: the venue's network printers, what they print, their paper and queue. */
export function Printing() {
  const { data, reload } = usePrinters();
  const test = useTestPrint();
  const [editing, setEditing] = useState<RelayPrinter | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stations = data?.stations ?? [];
  const names = new Map(stations.map((s) => [s.id, s.name]));
  const prints = (p: RelayPrinter) =>
    [
      ...(p.receipts ? ['Receipts'] : []),
      ...p.stationIds.map((id) => names.get(id) ?? 'A removed station'),
    ].join(', ') || 'Nothing yet';

  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The Relay refused it');
    }
    reload();
  };

  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-display font-semibold">Printing</h1>
        <Button
          variant="outline"
          onClick={() => void test.run().then(reload)}
          disabled={test.busy || !data?.printers.length}
        >
          <Printer aria-hidden />
          Test print
        </Button>
      </div>
      <p className="max-w-160 text-body-lg text-muted-foreground">
        Kitchen tickets print when a terminal sends an order, receipts when someone taps Print. They
        print from this Relay, also without internet. A printer that is off or out of paper keeps
        its jobs and prints them when it is back; after 15 minutes they wait here for Print again.
      </p>
      <PrintMessage message={test.message} />
      {error ? (
        <p role="alert" className="rounded-lg bg-danger-soft p-2 text-body-lg text-danger">
          {error}
        </p>
      ) : null}

      <Table aria-label="Printers">
        <TableHeader>
          <TableRow>
            <TableHead>Printer</TableHead>
            <TableHead>Prints</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Queue</TableHead>
            <TableHead className="text-right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {data && data.printers.length === 0 ? (
            <TableRow>
              <TableCell colSpan={5} className="text-center text-muted-foreground">
                No printers yet: add one below.
              </TableCell>
            </TableRow>
          ) : null}
          {data?.printers.map((p) => (
            <TableRow key={p.id}>
              <TableCell className="h-7">
                <div className="font-medium">{p.name}</div>
                <div className="text-body-sm text-muted-foreground tabular-nums">
                  {p.host}:{p.port} · {p.columns === 32 ? '58 mm' : '80 mm'}
                </div>
              </TableCell>
              <TableCell className="max-w-40 truncate">{prints(p)}</TableCell>
              <TableCell>
                <div className="flex items-center gap-1">
                  <PrinterPill printer={p} />
                  <span className="text-body-sm text-muted-foreground">{p.detail}</span>
                </div>
              </TableCell>
              <TableCell className="text-body-sm">
                {p.waiting ? <div>{p.waiting} waiting</div> : null}
                {p.failed ? <div className="text-danger">{p.failed} not printed</div> : null}
                {!p.waiting && !p.failed ? (
                  <span className="text-muted-foreground">
                    {p.lastPrintedAt ? `Last printed ${clock(p.lastPrintedAt)}` : 'Empty'}
                  </span>
                ) : null}
              </TableCell>
              <TableCell>
                <div className="flex justify-end gap-0.5">
                  {p.failed ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        void act(() => call(`/relay/printers/${p.id}/retry`, { method: 'POST' }))
                      }
                    >
                      <RotateCcw aria-hidden />
                      Print again
                    </Button>
                  ) : null}
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Test print on ${p.name}`}
                    onClick={() => void test.run(p.id).then(reload)}
                  >
                    <Printer aria-hidden />
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Edit ${p.name}`}
                    onClick={() => setEditing(p)}
                  >
                    <Pencil aria-hidden />
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Remove ${p.name}`}
                    onClick={() => {
                      if (window.confirm(`Remove ${p.name}? What it has not printed is dropped.`))
                        void act(() => call(`/relay/printers/${p.id}`, { method: 'DELETE' }));
                    }}
                  >
                    <Trash2 aria-hidden />
                  </Button>
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      {data ? (
        <PrinterForm
          key={editing?.id ?? 'new'}
          stations={stations}
          editing={editing}
          onDone={() => {
            setEditing(null);
            reload();
          }}
        />
      ) : null}
    </>
  );
}
