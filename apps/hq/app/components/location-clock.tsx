import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { clockOf, type Clock } from '../lib/clock';

interface Zones {
  here: Clock;
  of: (locationId: string | null | undefined) => Clock;
}

const zonesOf = (
  locations: readonly { id: string; timezone: string; kind?: string }[],
  currentLocationId: string | null,
): Zones => {
  const clocks = new Map(locations.map((l) => [l.id, clockOf(l.timezone)]));
  // The selected location, else the first venue: the one the pages about a single venue open.
  const first =
    locations.find((l) => l.id === currentLocationId) ??
    locations.find((l) => l.kind === 'venue') ??
    locations[0];
  const here = (first && clocks.get(first.id)) ?? clockOf('UTC');
  return { here, of: (id) => (id ? clocks.get(id) : undefined) ?? here };
};

const LocationClocks = createContext<Zones>(zonesOf([], null));

/** Around every signed-in page: whose clock its times are read from. */
export function LocationClock({
  locations,
  currentLocationId,
  children,
}: {
  locations: readonly { id: string; timezone: string; kind?: string }[];
  currentLocationId: string | null;
  children: ReactNode;
}) {
  const zones = useMemo(
    () => zonesOf(locations, currentLocationId),
    [locations, currentLocationId],
  );
  return <LocationClocks.Provider value={zones}>{children}</LocationClocks.Provider>;
}

/** The clock of the selected location. */
export const useClock = (): Clock => useContext(LocationClocks).here;

/** The clock of any location by its id, for lists over several. */
export const useClockOf = (): Zones['of'] => useContext(LocationClocks).of;
