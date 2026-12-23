import { hqPageKeySchema } from '@tably/domain';
import { redirect } from 'react-router';
import { api } from '../lib/api.server';
import type { Route } from './+types/page-favourites';

export const loader = () => redirect('/');

/** Stars or unstars a page in the sidebar. */
export async function action({ request, context }: Route.ActionArgs) {
  const form = await request.formData();
  const key = hqPageKeySchema.safeParse(form.get('key'));
  if (!key.success) return { ok: false };
  const res = await api(context, `/me/page-favourites/${key.data}`, {
    method: form.get('intent') === 'star' ? 'PUT' : 'DELETE',
  });
  return { ok: res.ok };
}
