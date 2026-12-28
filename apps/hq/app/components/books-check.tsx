import { cn } from '@tably/ui';
import { AlertTriangle, Check } from 'lucide-react';
import type { ReactNode } from 'react';

/** Whether a report equals its account in the books, in one line. */
export function BooksCheck({ matches, children }: { matches: boolean; children: ReactNode }) {
  const Icon = matches ? Check : AlertTriangle;
  return (
    <p
      role={matches ? 'status' : 'alert'}
      className={cn(
        'flex items-center gap-1 rounded-md px-2 py-1.5 text-body',
        matches ? 'bg-success-soft text-success' : 'bg-danger-soft text-danger',
      )}
    >
      <Icon aria-hidden className="size-2 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

/** Relays that are away or still sending: what they did may be missing. */
export function NotInSync({ names }: { names: readonly string[] }) {
  if (names.length === 0) return null;
  return (
    <p role="status" className="rounded-md bg-warning-soft px-2 py-1.5 text-body text-warning">
      {names.join(', ')}: the Relay is away or still sending. The latest bills may be missing here.
    </p>
  );
}
