import { PIN_MAX_LENGTH, PIN_MIN_LENGTH } from '@tably/domain';
import { Avatar, Button, Card, cn, PinPad } from '@tably/ui';
import { LockKeyhole } from 'lucide-react';
import { useEffect, useState } from 'react';

interface Manager {
  membershipId: string;
  displayName: string;
}

/** After this long without a key press, click or touch, the console signs out (plan §12). */
export const IDLE_SIGN_OUT_MS = 15 * 60_000;

export async function signOut() {
  await fetch('/relay/console/sign-out', { method: 'POST' });
}

/** Sign the console out after `IDLE_SIGN_OUT_MS` without input. */
export function useIdleSignOut(active: boolean, onSignedOut: () => void) {
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout>;
    const reset = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void signOut().then(onSignedOut), IDLE_SIGN_OUT_MS);
    };
    const events = ['pointerdown', 'keydown', 'wheel'] as const;
    for (const e of events) window.addEventListener(e, reset);
    reset();
    return () => {
      clearTimeout(timer);
      for (const e of events) window.removeEventListener(e, reset);
    };
  }, [active, onSignedOut]);
}

/**
 * The console's lock screen once the Relay is paired (plan §12): a manager taps their name and enters their PIN.
 * The same PIN and lockout as on the tablets (five wrong PINs lock it for 15 minutes).
 */
export function ConsoleSignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [managers, setManagers] = useState<Manager[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void fetch('/relay/console/managers')
      .then((res) => res.json() as Promise<{ managers?: Manager[] }>)
      .then((body) => setManagers(body.managers ?? []))
      .catch(() => setManagers([]));
  }, []);

  const onPin = async (pin: string) => {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/relay/console/sign-in', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ membershipId: selected, pin }),
      });
      if (res.ok) onSignedIn();
      else {
        const body = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        setError(body?.error?.message ?? 'Could not sign in');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-1.5">
        <LockKeyhole className="size-3 text-primary" aria-hidden />
        <h1 className="text-display font-semibold">Manager sign-in</h1>
      </div>
      <p className="max-w-150 text-body-lg text-muted-foreground">
        The Relay console is for managers. Choose your name and enter your PIN, the same one you use
        on the tablets.
      </p>
      <div className="flex flex-wrap items-start gap-2.5">
        <Card className="grid w-full max-w-80 gap-1 p-2.5" role="group" aria-label="Managers">
          {managers === null ? (
            <p className="text-body-lg text-muted-foreground">Loading…</p>
          ) : managers.length === 0 ? (
            <p className="text-body-lg text-muted-foreground">
              No manager with a PIN for this location yet. In Tably HQ, give a manager a PIN under
              Staff.
            </p>
          ) : (
            managers.map((m) => (
              <Button
                key={m.membershipId}
                variant="ghost"
                aria-pressed={selected === m.membershipId}
                className={cn(
                  'h-6 justify-start gap-1.5',
                  selected === m.membershipId && 'bg-primary-soft text-primary',
                )}
                onClick={() => {
                  setSelected(m.membershipId);
                  setError(null);
                }}
              >
                <Avatar name={m.displayName} />
                {m.displayName}
              </Button>
            ))
          )}
        </Card>
        <Card className="flex w-full max-w-48 flex-col items-center gap-2 p-4">
          <PinPad
            key={selected}
            minLength={PIN_MIN_LENGTH}
            length={PIN_MAX_LENGTH}
            submitLabel="Sign in"
            label={selected ? 'Enter your PIN' : 'Choose your name first'}
            onComplete={(pin) => void onPin(pin)}
            disabled={busy || !selected}
            error={error}
            className="max-w-37"
          />
        </Card>
      </div>
    </div>
  );
}
