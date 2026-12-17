import type { AuthTokens } from '@tably/domain';
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@tably/ui';
import { UtensilsCrossed } from 'lucide-react';
import { Form, redirect, useNavigation } from 'react-router';
import { FormError, TextField, type ActionResult } from '../components/bits';
import { authFromTokens } from '../lib/api.server';
import { apiUrl } from '../lib/env.server';
import { readAuth, writeAuth } from '../lib/session.server';
import type { Route } from './+types/login';

export const meta: Route.MetaFunction = () => [{ title: 'Sign in · Tably HQ' }];

const safeNext = (value: string | null): string =>
  value && value.startsWith('/') && !value.startsWith('//') ? value : '/';

export async function loader({ request }: Route.LoaderArgs) {
  if (await readAuth(request)) throw redirect('/');
  return { next: safeNext(new URL(request.url).searchParams.get('next')) };
}

export async function action({ request }: Route.ActionArgs): Promise<ActionResult | Response> {
  const form = await request.formData();
  const res = await fetch(`${apiUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: String(form.get('email') ?? ''),
      password: String(form.get('password') ?? ''),
    }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as {
      error?: { code: string; message: string };
    } | null;
    if (res.status === 429)
      return { ok: false, error: 'Too many attempts. Wait a minute and try again.' };
    if (res.status === 400) return { ok: false, error: 'Enter your email and password.' };
    return {
      ok: false,
      error:
        body?.error?.code === 'INVALID_CREDENTIALS'
          ? 'Incorrect email or password.'
          : (body?.error?.message ?? 'Could not sign in.'),
    };
  }
  const tokens = (await res.json()) as AuthTokens;
  return redirect(safeNext(String(form.get('next') ?? '/')), {
    headers: { 'Set-Cookie': await writeAuth(authFromTokens(tokens)) },
  });
}

export default function Login({ loaderData, actionData }: Route.ComponentProps) {
  const busy = useNavigation().state === 'submitting';
  return (
    <main className="flex min-h-dvh items-center justify-center bg-surface p-2">
      <Card className="w-full max-w-45">
        <CardHeader className="items-center text-center">
          <div className="flex size-6 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <UtensilsCrossed className="size-3" aria-hidden />
          </div>
          <CardTitle className="text-xl">Sign in to Tably HQ</CardTitle>
          <CardDescription>Use your back-office email and password.</CardDescription>
        </CardHeader>
        <CardContent>
          <Form method="post" className="grid gap-2">
            <input type="hidden" name="next" value={loaderData.next} />
            <TextField
              id="email"
              name="email"
              type="email"
              label="Email"
              autoComplete="username"
              required
              autoFocus
            />
            <TextField
              id="password"
              name="password"
              type="password"
              label="Password"
              autoComplete="current-password"
              required
            />
            <FormError message={actionData && !actionData.ok ? actionData.error : null} />
            <Button type="submit" disabled={busy}>
              {busy ? 'Signing in…' : 'Sign in'}
            </Button>
          </Form>
        </CardContent>
      </Card>
    </main>
  );
}
