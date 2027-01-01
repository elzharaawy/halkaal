import { hqKitchenStepsSchema, type HqKitchenBoard } from '@tably/domain';
import { fail, type ActionResult } from '../components/bits';
import { apiOrThrow, type Ctx } from './api.server';
import { send, text } from './bank.server';
import { loadVenue } from './venue.server';

export const ID = /^[0-9a-f-]{36}$/;

/** What each of the three kitchen pages opens with; `/kitchen/board` keeps it up to date. */
export async function loadKitchenBoard(request: Request, context: Ctx) {
  const { id } = await loadVenue(request, context);
  return { board: await apiOrThrow<HqKitchenBoard>(context, `/locations/${id}/kitchen-board`) };
}

function readSteps(form: FormData) {
  try {
    return hqKitchenStepsSchema.safeParse({ steps: JSON.parse(text(form, 'steps')) }).data;
  } catch {
    return undefined;
  }
}

/** The buttons of the kitchen pages. They name their location: another tab may have switched to another one. */
export async function kitchenAction(request: Request, context: Ctx): Promise<ActionResult> {
  const form = await request.formData();
  const at = `/locations/${text(form, 'locationId')}`;
  const ticket = `${at}/kitchen-tickets/${text(form, 'ticketId')}`;
  const named = (...fields: string[]) => fields.every((f) => ID.test(text(form, f)));
  switch (text(form, 'intent')) {
    case 'steps': {
      const body = readSteps(form);
      if (named('locationId', 'ticketId') && body) return send(context, `${ticket}/steps`, body);
      break;
    }
    case 'bump':
      if (named('locationId', 'ticketId')) return send(context, `${ticket}/bump`);
      break;
    case 'served':
      if (named('locationId', 'ticketId')) return send(context, `${ticket}/served`);
      break;
    case 'recall':
      if (named('locationId')) return send(context, `${at}/kitchen-recall`);
      break;
    case 'back-on':
      if (named('locationId', 'itemId'))
        return send(
          context,
          `${at}/items/${text(form, 'itemId')}/availability`,
          { isAvailable: true },
          'PUT',
        );
      break;
  }
  return fail('Something went wrong');
}
