import type { Floor, FloorTable, PairedDevice } from '@tably/domain';
import { Badge, Button, Modal, ModalContent, StatusPill } from '@tably/ui';
import { Check, Plus, ShoppingBag } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Staff } from './App';
import { api, ApiError } from './api';
import { formatMoney } from './selection';

const POLL_MS = 8_000;

export const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** Minutes since an ISO time, for "42m" labels. */
function since(iso: string, now: number) {
  const m = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000));
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

function TableButton({
  table,
  now,
  onClick,
}: {
  table: FloorTable;
  now: number;
  onClick: () => void;
}) {
  const o = table.order;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={
        o ? `Table ${table.name}, open order ${o.orderNumber}` : `Table ${table.name}, free`
      }
      style={{ left: `${table.posX}%`, top: `${table.posY}%` }}
      className={`absolute flex h-12 w-14 -translate-x-1/2 flex-col items-center justify-center rounded-lg border-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
        o
          ? 'border-primary bg-primary-subtle text-foreground'
          : 'border-border bg-background text-foreground hover:border-primary'
      }`}
    >
      <span className="text-lg font-semibold leading-none">{table.name}</span>
      {o ? (
        <>
          <span className="text-xs font-medium">{formatMoney(o.totalMinor)}</span>
          <span className="text-xs text-muted-foreground">{since(o.openedAt, now)}</span>
        </>
      ) : (
        <span className="text-xs text-muted-foreground">{table.seats} seats</span>
      )}
      {o?.allSent ? (
        <span className="absolute -right-1 -top-1 flex size-3 items-center justify-center rounded-full bg-success text-white">
          <Check className="size-2" aria-hidden />
        </span>
      ) : null}
    </button>
  );
}

export function FloorScreen({
  device,
  me,
  onOpen,
}: {
  device: PairedDevice['device'];
  me: Staff;
  onOpen: (orderId: string) => void;
}) {
  const [floor, setFloor] = useState<Floor | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [area, setAreaState] = useState<string | null>(() =>
    sessionStorage.getItem('tably.floorArea'),
  );
  const setArea = (a: string) => {
    sessionStorage.setItem('tably.floorArea', a);
    setAreaState(a);
  };
  const [now, setNow] = useState(() => Date.now());
  const [picking, setPicking] = useState<FloorTable | 'takeaway' | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);

  const load = useCallback(async () => {
    try {
      const f = await api.floor(device.locationId);
      if (!alive.current) return;
      setFloor(f);
      setError(null);
      setNow(Date.now());
    } catch (e) {
      if (alive.current) setError(e instanceof ApiError ? e.message : 'Could not load the floor');
    }
  }, [device.locationId]);

  useEffect(() => {
    alive.current = true;
    const first = setTimeout(() => void load(), 0);
    const timer = setInterval(() => void load(), POLL_MS);
    return () => {
      alive.current = false;
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [load]);

  const areas = [...new Set(floor?.tables.map((t) => t.area) ?? [])];
  const currentArea = area && areas.includes(area) ? area : (areas[0] ?? null);
  const shown = floor?.tables.filter((t) => t.area === currentArea) ?? [];

  const start = async (covers: number) => {
    if (!picking) return;
    setBusy(true);
    try {
      const order =
        picking === 'takeaway'
          ? await api.openOrder({ locationId: device.locationId, type: 'takeaway', covers: 1 })
          : await api.openOrder({
              locationId: device.locationId,
              type: 'dine_in',
              tableId: picking.id,
              covers,
            });
      setPicking(null);
      onOpen(order.id);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'TABLE_OCCUPIED') {
        const id = (e.details as { orderId?: string } | undefined)?.orderId;
        setPicking(null);
        if (id) onOpen(id);
        else void load();
      } else {
        setError(e instanceof ApiError ? e.message : 'Could not open the order');
        setPicking(null);
      }
    } finally {
      setBusy(false);
    }
  };

  const onTable = (t: FloorTable) => {
    if (t.order) onOpen(t.order.id);
    else setPicking(t);
  };

  return (
    <main className="flex min-h-0 flex-1 flex-col gap-2 p-2">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <div className="flex items-center gap-1" role="tablist" aria-label="Areas">
          {areas.map((a) => (
            <Button
              key={a}
              role="tab"
              aria-selected={a === currentArea}
              variant={a === currentArea ? 'primary' : 'outline'}
              onClick={() => setArea(a)}
            >
              {a}
            </Button>
          ))}
        </div>
        <div className="flex items-center gap-1">
          <span className="text-sm text-muted-foreground">Signed in as {me.displayName}</span>
          <Button variant="outline" onClick={() => setPicking('takeaway')}>
            <ShoppingBag aria-hidden /> New takeaway
          </Button>
        </div>
      </div>

      {error ? (
        <p role="alert" className="rounded-md bg-danger/10 px-1.5 py-1 text-sm text-danger">
          {error}
        </p>
      ) : null}

      <div className="grid min-h-0 flex-1 gap-2 lg:grid-cols-[1fr_16rem]">
        <section
          aria-label="Floor plan"
          className="relative min-h-40 rounded-lg border bg-background"
        >
          {floor === null ? (
            <p className="absolute inset-0 flex items-center justify-center text-muted-foreground">
              Loading…
            </p>
          ) : shown.length === 0 ? (
            <p className="absolute inset-0 flex items-center justify-center text-muted-foreground">
              No tables yet. Add them in HQ.
            </p>
          ) : (
            shown.map((t) => (
              <TableButton key={t.id} table={t} now={now} onClick={() => onTable(t)} />
            ))
          )}
        </section>

        <aside aria-label="Open takeaways" className="flex flex-col gap-1 overflow-auto">
          <h2 className="text-sm font-semibold">Takeaways</h2>
          {floor?.takeaways.length === 0 ? (
            <p className="text-sm text-muted-foreground">None open.</p>
          ) : null}
          {floor?.takeaways.map((o) => (
            <button
              key={o.id}
              type="button"
              onClick={() => onOpen(o.id)}
              className="flex items-center justify-between rounded-lg border bg-background p-1.5 text-left hover:border-primary"
            >
              <span>
                <span className="font-medium">#{o.orderNumber}</span>{' '}
                <span className="text-xs text-muted-foreground">{clock(o.openedAt)}</span>
              </span>
              <span className="flex items-center gap-1">
                {o.pendingCount > 0 ? <Badge tone="warning">{o.pendingCount} unsent</Badge> : null}
                <span className="font-medium">{formatMoney(o.totalMinor)}</span>
              </span>
            </button>
          ))}
          <div className="mt-auto flex gap-1 pt-1 text-xs text-muted-foreground">
            <StatusPill tone="success">Free</StatusPill>
            <StatusPill tone="primary">Open</StatusPill>
          </div>
        </aside>
      </div>

      <Modal open={picking !== null} onOpenChange={(o) => !o && setPicking(null)}>
        <ModalContent
          title={
            picking === 'takeaway' ? 'New takeaway order' : `Open table ${picking?.name ?? ''}`
          }
          description={picking === 'takeaway' ? undefined : 'How many guests?'}
        >
          {picking === 'takeaway' ? (
            <Button size="lg" disabled={busy} onClick={() => void start(1)}>
              <Plus aria-hidden /> Start order
            </Button>
          ) : (
            <div className="grid grid-cols-4 gap-1">
              {Array.from({ length: Math.max(8, picking?.seats ?? 8) }, (_, i) => i + 1).map(
                (n) => (
                  <Button
                    key={n}
                    size="lg"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void start(n)}
                  >
                    {n}
                  </Button>
                ),
              )}
            </div>
          )}
        </ModalContent>
      </Modal>
    </main>
  );
}
