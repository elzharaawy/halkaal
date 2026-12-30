import type { HqSearch } from '@tably/domain';
import { redirect } from 'react-router';
import { api } from '../lib/api.server';
import { businessOf } from '../lib/customers.server';
import type { Route } from './+types/search';

export const loader = () => redirect('/');

/**
 * What the top bar's search finds beside pages, in the business HQ is on. The text comes in the body and is never part of
 * an address, an error or a log: it may be a guest's name or phone number.
 */
export async function action({ request, context }: Route.ActionArgs) {
  const typed = await request.json().catch(() => null);
  const q = (typed as { q?: unknown } | null)?.q;
  if (typeof q !== 'string') return Response.json({ found: null }, { status: 400 });
  const { businessId, locationId } = await businessOf(request, context);
  const res = await api<HqSearch>(context, `/businesses/${businessId}/search`, {
    method: 'POST',
    body: { q, locationId },
  });
  return Response.json({ found: res.ok ? res.data : null }, { status: res.ok ? 200 : 502 });
}
