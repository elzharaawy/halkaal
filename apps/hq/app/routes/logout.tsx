import { redirect } from 'react-router';
import { getAuth } from '../lib/api.server';
import { apiUrl } from '../lib/env.server';
import { clearAuth } from '../lib/session.server';
import type { Route } from './+types/logout';

export const loader = () => redirect('/');

export async function action({ context }: Route.ActionArgs) {
  // Revoke the refresh token server-side so a copied cookie stops working.
  await fetch(`${apiUrl}/api/v1/auth/logout`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refreshToken: getAuth(context).refreshToken }),
  }).catch(() => undefined);
  return redirect('/login', { headers: { 'Set-Cookie': await clearAuth() } });
}
