import type { AuthTokens } from '@tably/domain';
import { redirect } from 'react-router';
import { api, authFromTokens, setAuth } from '../lib/api.server';
import { locationCookie } from '../lib/session.server';
import type { Route } from './+types/switch';

export const loader = () => redirect('/');

/** Handles the header switchers: which location to work in, and which organisation to sign into. */
export async function action({ request, context }: Route.ActionArgs) {
  const form = await request.formData();
  const back = (() => {
    const to = String(form.get('redirectTo') ?? '/');
    return to.startsWith('/') && !to.startsWith('//') ? to : '/';
  })();

  if (form.get('intent') === 'location') {
    const id = String(form.get('locationId') ?? '');
    return redirect(back, {
      headers: {
        'Set-Cookie': await locationCookie.serialize(
          id === 'all' ? '' : id,
          id === 'all' ? { maxAge: 0 } : {},
        ),
      },
    });
  }

  if (form.get('intent') === 'organisation') {
    const result = await api<AuthTokens>(context, '/auth/switch-org', {
      method: 'POST',
      body: { orgId: String(form.get('orgId') ?? '') },
    });
    if (!result.ok)
      throw new Response(result.error?.message ?? 'Could not switch organisation', {
        status: result.status,
      });
    setAuth(context, authFromTokens(result.data));
    // A location from the previous organisation is meaningless here.
    return redirect('/', {
      headers: { 'Set-Cookie': await locationCookie.serialize('', { maxAge: 0 }) },
    });
  }
  throw new Response('Unknown intent', { status: 400 });
}
