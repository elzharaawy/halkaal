import type { HqKitchenBoard, HqKitchenTap } from '@tably/domain';
import { api, apiOrThrow, type ApiResult, type Ctx } from './api.server';
import { loadVenue } from './venue.server';

/** What each of the three kitchen pages opens with; `/kitchen/board` keeps it up to date. */
export async function loadKitchenBoard(request: Request, context: Ctx) {
  const { id } = await loadVenue(request, context);
  return { board: await apiOrThrow<HqKitchenBoard>(context, `/locations/${id}/kitchen-board`) };
}

/** The location a kitchen page's own requests name; null when it names none. */
export function locationOf(request: Request): string | null {
  const id = new URL(request.url).searchParams.get('location') ?? '';
  return /^[0-9a-f-]{36}$/.test(id) ? id : null;
}

export function tapKitchen(context: Ctx, tap: HqKitchenTap): Promise<ApiResult<unknown>> {
  const at = `/locations/${tap.locationId}`;
  const post = (path: string, body?: unknown) =>
    api(context, `${at}${path}`, { method: 'POST', ...(body ? { body } : {}) });
  switch (tap.tap) {
    case 'steps':
      return post(`/kitchen-tickets/${tap.ticketId}/steps`, { steps: tap.steps });
    case 'bump':
      return post(`/kitchen-tickets/${tap.ticketId}/bump`);
    case 'served':
      return post(`/kitchen-tickets/${tap.ticketId}/served`);
    case 'recall':
      return post('/kitchen-recall');
    case 'sell':
      return api(context, `${at}/items/${tap.itemId}/availability`, {
        method: 'PUT',
        body: { isAvailable: tap.isAvailable },
      });
  }
}
