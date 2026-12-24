import type { AuthTokens } from '@tably/domain';
import { Button, Card, CardContent, CardHeader, CardTitle } from '@tably/ui';
import { useEffect, useRef } from 'react';
import { useFetcher } from 'react-router';
import {
  FormError,
  PageHeader,
  SettingsTabs,
  TextField,
  fail,
  type ActionResult,
} from '../components/bits';
import { api, apiOrThrow, authFromTokens, setAuth } from '../lib/api.server';
import { send, text } from '../lib/bank.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/settings-profile';

export const meta: Route.MetaFunction = () => [{ title: 'Your profile · Tably HQ' }];

export const handle: PageHandle = { section: 'Settings', title: 'Your profile' };

export async function loader({ context }: Route.LoaderArgs) {
  const { user } = await apiOrThrow<{ user: { displayName: string; email: string | null } }>(
    context,
    '/me',
  );
  return { user };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  if (text(form, 'intent') === 'name')
    return send(context, '/me', { displayName: text(form, 'displayName') }, 'PATCH');
  // Passwords as typed: spaces count.
  const typed = (key: string) => String(form.get(key) ?? '');
  const newPassword = typed('newPassword');
  if (newPassword.length < 10) return fail('Use at least 10 characters for the new password');
  if (newPassword !== typed('repeat')) return fail('The two new passwords are not the same');
  const res = await api<AuthTokens>(context, '/me/password', {
    method: 'POST',
    body: { currentPassword: typed('currentPassword'), newPassword },
  });
  if (!res.ok) return fail(res.error?.message ?? 'Something went wrong');
  // Every session has ended; this browser goes on with the new one.
  setAuth(context, authFromTokens(res.data));
  return { ok: true };
}

function Saved({ show, children }: { show: boolean; children: string }) {
  return show ? (
    <p role="status" className="text-body text-success">
      {children}
    </p>
  ) : null;
}

/** Your own name and password. Email, role and PIN stay with whoever manages staff. */
export default function Profile({ loaderData }: Route.ComponentProps) {
  const { user } = loaderData;
  const name = useFetcher<typeof action>();
  const password = useFetcher<typeof action>();
  const form = useRef<HTMLFormElement>(null);
  const changed = password.state === 'idle' && password.data?.ok === true;
  useEffect(() => {
    if (changed) form.current?.reset();
  }, [changed]);
  const error = (f: typeof name) => (f.data && !f.data.ok ? f.data.error : null);
  return (
    <>
      <PageHeader description="Your name and password. They are the same in every organisation you belong to." />
      <SettingsTabs />
      <div className="grid items-start gap-3 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Your name</CardTitle>
          </CardHeader>
          <CardContent>
            <name.Form method="post" className="grid gap-2">
              <input type="hidden" name="intent" value="name" />
              <TextField
                id="displayName"
                label="Name"
                hint="Shown to colleagues, on the tablets and on records you make from now on."
                defaultValue={user.displayName}
                autoComplete="name"
                maxLength={120}
                required
              />
              <TextField
                id="email"
                label="Email"
                hint="You sign in with it. It cannot be changed here."
                defaultValue={user.email ?? ''}
                disabled
              />
              <FormError message={error(name)} />
              <div className="flex items-center gap-1.5">
                <Button type="submit" disabled={name.state !== 'idle'}>
                  Save name
                </Button>
                <Saved show={name.state === 'idle' && name.data?.ok === true}>Saved.</Saved>
              </div>
            </name.Form>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Password</CardTitle>
          </CardHeader>
          <CardContent>
            <password.Form ref={form} method="post" className="grid gap-2">
              <input type="hidden" name="intent" value="password" />
              {/* Tells a password manager whose password this is. */}
              <input
                type="text"
                autoComplete="username"
                defaultValue={user.email ?? ''}
                className="hidden"
                tabIndex={-1}
                aria-hidden
              />
              <TextField
                id="currentPassword"
                label="Current password"
                type="password"
                autoComplete="current-password"
                maxLength={200}
                required
              />
              <TextField
                id="newPassword"
                label="New password"
                hint="At least 10 characters."
                type="password"
                autoComplete="new-password"
                minLength={10}
                maxLength={200}
                required
              />
              <TextField
                id="repeat"
                label="New password again"
                type="password"
                autoComplete="new-password"
                maxLength={200}
                required
              />
              <p className="text-body-sm text-muted-foreground">
                Changing it signs you out of HQ everywhere else. Your PIN for the tablets stays the
                same.
              </p>
              <FormError message={error(password)} />
              <div className="flex items-center gap-1.5">
                <Button type="submit" disabled={password.state !== 'idle'}>
                  Change password
                </Button>
                <Saved show={changed}>Password changed. Other sessions are signed out.</Saved>
              </div>
            </password.Form>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
