import type { PairedDevice, StaffListItem } from '@tably/domain';
import { Button, Modal, ModalContent, PinPad, StatusPill } from '@tably/ui';
import { LogOut, UtensilsCrossed } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, deviceToken, session, tokenClaims } from './api';
import { FloorScreen } from './floor';
import { localDb } from './local-db';
import { OrderScreen } from './order-screen';
import { useOnline } from './use-online';

type Device = PairedDevice['device'];
export interface Staff {
  membershipId: string;
  displayName: string;
  canVoid: boolean;
  locationId: string;
}

const initials = (name: string) =>
  name
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2);

function PairScreen({ onPaired }: { onPaired: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-3">
      <h1 className="text-2xl font-semibold">Pair this terminal</h1>
      <p className="max-w-48 text-center text-muted-foreground">
        In HQ, open Devices, choose “Pair a device” and enter the 6-digit code here.
      </p>
      <PinPad
        length={6}
        label="Pairing code"
        disabled={busy}
        error={error}
        onComplete={async (code) => {
          setBusy(true);
          setError(null);
          try {
            const paired = await api.pair(code);
            deviceToken.set(paired.deviceToken);
            onPaired();
          } catch (e) {
            setError(e instanceof ApiError ? e.message : 'Could not pair');
          } finally {
            setBusy(false);
          }
        }}
      />
    </div>
  );
}

function SignIn({
  staff,
  notice,
  onSignedIn,
}: {
  staff: StaffListItem[];
  notice: string | null;
  onSignedIn: (s: Staff) => void;
}) {
  const [selected, setSelected] = useState<StaffListItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const onPin = async (pin: string) => {
    if (!selected) return;
    setBusy(true);
    try {
      const token = await api.pinLogin(selected.membershipId, pin);
      session.set(token.accessToken);
      const claims = tokenClaims(token.accessToken);
      setSelected(null);
      setError(null);
      onSignedIn({
        membershipId: token.membershipId,
        displayName: token.displayName,
        canVoid: claims.perms.includes('orders:void'),
        locationId: claims.lid ?? '',
      });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not sign in');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-3">
      <h1 className="text-2xl font-semibold">Who&apos;s working?</h1>
      {notice ? (
        <p role="status" className="text-sm text-warning">
          {notice}
        </p>
      ) : null}
      <div className="grid w-full max-w-90 grid-cols-2 gap-2 sm:grid-cols-3">
        {staff.map((s) => (
          <button
            key={s.membershipId}
            type="button"
            onClick={() => {
              setError(null);
              setSelected(s);
            }}
            className="flex flex-col items-center gap-1 rounded-lg border bg-background p-3 transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="flex size-8 items-center justify-center rounded-full bg-primary-subtle text-xl font-semibold text-primary dark:text-ring">
              {initials(s.displayName)}
            </span>
            <span className="font-medium">{s.displayName}</span>
            <span className="text-xs capitalize text-muted-foreground">{s.role}</span>
          </button>
        ))}
        {staff.length === 0 ? (
          <p className="col-span-full text-center text-muted-foreground">
            No staff have a PIN for this location yet. Add them in HQ.
          </p>
        ) : null}
      </div>
      <Modal open={selected !== null} onOpenChange={(open) => !open && setSelected(null)}>
        <ModalContent
          title={selected?.displayName ?? ''}
          description="Enter your PIN"
          className="justify-items-center"
        >
          <PinPad length={4} onComplete={onPin} disabled={busy} error={error} />
        </ModalContent>
      </Modal>
    </div>
  );
}

type View = { name: 'floor' } | { name: 'order'; orderId: string };

export function App() {
  const online = useOnline();
  const [pending, setPending] = useState<number | null>(null);
  const [device, setDevice] = useState<Device | null>(null);
  const [staffList, setStaffList] = useState<StaffListItem[]>([]);
  const [phase, setPhase] = useState<'loading' | 'unpaired' | 'ready' | 'error'>('loading');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [me, setMe] = useState<Staff | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [view, setView] = useState<View>({ name: 'floor' });

  useEffect(() => {
    localDb.pendingCount().then(setPending, () => setPending(null));
  }, []);

  const loadDevice = useCallback(async () => {
    if (!deviceToken.get()) {
      setPhase('unpaired');
      return;
    }
    try {
      const [d, s] = await Promise.all([api.device(), api.staff()]);
      setDevice(d);
      setStaffList(s.staff);
      setPhase('ready');
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        deviceToken.clear(); // revoked in HQ
        setPhase('unpaired');
      } else {
        setLoadError(e instanceof ApiError ? e.message : 'Something went wrong');
        setPhase('error');
      }
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(() => void loadDevice(), 0);
    return () => clearTimeout(first);
  }, [loadDevice]);

  const signOut = useCallback((message: string | null = null) => {
    session.set(null);
    setMe(null);
    setView({ name: 'floor' });
    setNotice(message);
  }, []);

  useEffect(() => {
    session.onUnauthorised(() => signOut('Your session ended. Please sign in again.'));
  }, [signOut]);

  return (
    <div className="flex h-dvh flex-col bg-surface">
      <header className="flex h-8 shrink-0 items-center justify-between border-b bg-background px-3">
        <div className="flex items-center gap-1">
          <div className="flex size-4 items-center justify-center rounded-md bg-primary text-primary-foreground">
            <UtensilsCrossed className="size-2" aria-hidden />
          </div>
          <div className="leading-tight">
            <div className="text-sm font-semibold">{device?.businessName ?? 'Tably'}</div>
            <div className="text-xs text-muted-foreground">
              {device ? `${device.locationName} · ${device.name}` : 'Terminal'}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1">
          {pending ? <StatusPill tone="neutral">{pending} queued</StatusPill> : null}
          <StatusPill tone={online ? 'success' : 'warning'} pulse={!online}>
            {online ? 'Online' : 'Offline'}
          </StatusPill>
          {me ? (
            <Button variant="ghost" size="sm" onClick={() => signOut()}>
              <LogOut aria-hidden /> {me.displayName}
            </Button>
          ) : null}
        </div>
      </header>

      {phase === 'loading' ? (
        <p className="m-auto text-muted-foreground">Loading…</p>
      ) : phase === 'unpaired' ? (
        <PairScreen
          onPaired={() => {
            setPhase('loading');
            void loadDevice();
          }}
        />
      ) : phase === 'error' ? (
        <div className="m-auto flex flex-col items-center gap-1">
          <p role="alert" className="text-danger">
            {loadError}
          </p>
          <Button
            onClick={() => {
              setPhase('loading');
              void loadDevice();
            }}
          >
            Try again
          </Button>
        </div>
      ) : !me || !device ? (
        <SignIn
          staff={staffList}
          notice={notice}
          onSignedIn={(s) => {
            setNotice(null);
            setMe(s);
          }}
        />
      ) : view.name === 'floor' ? (
        <FloorScreen
          device={device}
          me={me}
          onOpen={(orderId) => setView({ name: 'order', orderId })}
        />
      ) : (
        <OrderScreen
          key={view.orderId}
          orderId={view.orderId}
          device={device}
          me={me}
          onBack={() => setView({ name: 'floor' })}
        />
      )}
    </div>
  );
}
