import type {
  HqKitchenBoard,
  HqKitchenStep,
  HqKitchenTap,
  KitchenItem,
  KitchenTicket,
} from '@tably/domain';
import type { KitchenItems, KitchenServer } from '@tably/ui/kitchen';

/** In words for the person who tapped. */
class Refused extends Error {}

const GONE = 'HQ cannot be reached right now. Try again in a moment.';

async function ask<T>(path: string, body?: HqKitchenTap): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      signal: AbortSignal.timeout(10_000),
      ...(body
        ? {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {}),
    });
  } catch {
    throw new Refused(GONE);
  }
  // The sign-in ended meanwhile: HQ sent its sign-in page instead.
  if (res.redirected) throw new Refused('You were signed out. Load the page again to sign in.');
  const answer = (await res.json().catch(() => null)) as unknown;
  if (!res.ok) throw new Refused((answer as { error?: string } | null)?.error ?? GONE);
  return answer as T;
}

export const tapIn = async (tap: HqKitchenTap): Promise<KitchenTicket | null> =>
  (await ask<{ ticket: KitchenTicket | null }>('/kitchen/tap', tap)).ticket;

/** HQ behind the shared board: the same taps as the kitchen screen's, by whoever is signed in. */
export function hqKitchen(locationId: string): KitchenServer<HqKitchenBoard> {
  const items = (ticketId: string, ...steps: HqKitchenStep[]) =>
    tapIn({ tap: 'steps', locationId, ticketId, steps });
  return {
    board: () => ask(`/kitchen/board?location=${locationId}`),
    steps: (ticketId, steps) => items(ticketId, ...steps),
    step: (ticketId, lineId, step) => items(ticketId, { lineId, ...step }),
    cantMake: (ticketId, lineId, request) => items(ticketId, { lineId, ask: request }),
    canMake: (ticketId, lineId, askId) => items(ticketId, { lineId, withdraw: askId }),
    bump: (ticketId) => tapIn({ tap: 'bump', locationId, ticketId }),
    recall: () => tapIn({ tap: 'recall', locationId }),
    says: (error) => (error instanceof Refused ? error.message : null),
  };
}

export const hqItems = (locationId: string): KitchenItems => ({
  load: () => ask<KitchenItem[]>(`/kitchen/items?location=${locationId}`),
  save: (item, isAvailable) => tapIn({ tap: 'sell', locationId, itemId: item.id, isAvailable }),
});
