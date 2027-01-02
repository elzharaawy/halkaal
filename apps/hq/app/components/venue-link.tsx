import type { VenueLink } from '@tably/domain';
import { WifiOff } from 'lucide-react';

/** How soon the location's tablets get what is changed on this page; a warning while its Relay is offline. */
export function VenueLinkNote({ link, what }: { link: VenueLink; what: string }) {
  if (link !== 'relay_offline')
    return (
      <p className="text-body-sm text-muted-foreground">
        {what} reach the tablets within{' '}
        {link === 'relay' ? 'a minute, through the Relay' : 'seconds'}.
      </p>
    );
  return (
    <p
      role="status"
      className="flex items-center gap-1 rounded-md bg-warning-soft px-2 py-1 text-body"
    >
      <WifiOff className="size-2.5 shrink-0 text-warning" aria-hidden />
      This location's Relay is offline. {what} are saved here and reach the tablets when it is back.
    </p>
  );
}
