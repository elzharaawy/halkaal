import { hqKitchenTapSchema } from '@tably/domain';
import { redirect } from 'react-router';
import { tapKitchen } from '../lib/hq-kitchen.server';
import type { Route } from './+types/kitchen-tap';

export const loader = () => redirect('/kitchen/display');

/**
 * Every button of the kitchen pages. Not a form of the page: a tap must not load all of it again, and the next tap does not
 * wait for this one. The answer is the ticket as it now is; null when the venue's Relay was asked (202) or there is none.
 */
export async function action({ request, context }: Route.ActionArgs) {
  const tap = hqKitchenTapSchema.safeParse(await request.json().catch(() => null));
  if (!tap.success)
    return Response.json({ error: 'That did not work. Load the page again.' }, { status: 400 });
  const res = await tapKitchen(context, tap.data);
  return res.ok
    ? Response.json({ ticket: res.status === 200 && tap.data.tap !== 'sell' ? res.data : null })
    : Response.json({ error: res.error?.message }, { status: res.status });
}
