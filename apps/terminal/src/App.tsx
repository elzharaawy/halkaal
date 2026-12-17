import { Button, Card, Modal, ModalContent, PinPad, StatusPill } from '@tably/ui';
import { UtensilsCrossed } from 'lucide-react';
import { useEffect, useState } from 'react';
import { localDb } from './local-db';
import { useOnline } from './use-online';

// Phase 0 placeholder staff list (mirrors the dev seed). Phase 1 loads it from
// GET /api/v1/terminal/staff through the Relay, using this terminal's device token.
const STAFF = [
  { membershipId: 'marco', displayName: 'Marco Rossi', role: 'Staff' },
  { membershipId: 'giulia', displayName: 'Giulia Bianchi', role: 'Manager' },
  { membershipId: 'sam', displayName: 'Sam Patel', role: 'Staff' },
];

function initials(name: string) {
  return name
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2);
}

export function App() {
  const online = useOnline();
  const [pending, setPending] = useState<number | null>(null);
  const [selected, setSelected] = useState<(typeof STAFF)[number] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [signedIn, setSignedIn] = useState<string | null>(null);

  useEffect(() => {
    localDb.pendingCount().then(setPending, () => setPending(null));
  }, []);

  const onPin = (pin: string) => {
    // Placeholder: phase 1 calls POST /api/v1/auth/pin-login via the Relay.
    if (pin === '1234') {
      setSignedIn(selected!.displayName);
      setSelected(null);
      setError(null);
    } else {
      setError('Incorrect PIN');
    }
  };

  return (
    <div className="flex min-h-dvh flex-col bg-surface">
      <header className="flex h-8 items-center justify-between border-b bg-background px-3">
        <div className="flex items-center gap-1">
          <div className="flex size-4 items-center justify-center rounded-md bg-primary text-primary-foreground">
            <UtensilsCrossed className="size-2" aria-hidden />
          </div>
          <div className="leading-tight">
            <div className="text-sm font-semibold">Nonna&apos;s Kitchen</div>
            <div className="text-xs text-muted-foreground">Camden High St · Terminal 1</div>
          </div>
        </div>
        <div className="flex items-center gap-1">
          {pending !== null ? <StatusPill tone="neutral">{pending} queued</StatusPill> : null}
          <StatusPill tone={online ? 'success' : 'warning'} pulse={!online}>
            {online ? 'Online' : 'Offline'}
          </StatusPill>
        </div>
      </header>

      <main className="flex flex-1 flex-col items-center justify-center gap-3 p-3">
        {signedIn ? (
          <Card className="flex flex-col items-center gap-2 p-4">
            <h1 className="text-2xl font-semibold">Welcome, {signedIn}</h1>
            <p className="text-muted-foreground">The order screen arrives in phase 1.</p>
            <Button variant="outline" onClick={() => setSignedIn(null)}>
              Sign out
            </Button>
          </Card>
        ) : (
          <>
            <h1 className="text-2xl font-semibold">Who&apos;s working?</h1>
            <div className="grid w-full max-w-90 grid-cols-2 gap-2 sm:grid-cols-3">
              {STAFF.map((s) => (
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
                  <span className="text-xs text-muted-foreground">{s.role}</span>
                </button>
              ))}
            </div>
          </>
        )}
      </main>

      <Modal open={selected !== null} onOpenChange={(open) => !open && setSelected(null)}>
        <ModalContent
          title={selected?.displayName ?? ''}
          description="Enter your 4-digit PIN (demo: 1234)"
          className="justify-items-center"
        >
          <PinPad length={4} onComplete={onPin} error={error} />
        </ModalContent>
      </Modal>
    </div>
  );
}
