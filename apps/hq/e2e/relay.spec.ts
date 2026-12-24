import { expect, test, type Page } from '@playwright/test';
import { generateKeyPairSync } from 'node:crypto';
import { closeOpenDrawer } from './drawer';

const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
}

test('pair a Relay: steps, the 6-character code, the network check', async ({ page, request }) => {
  // The Relay runs its own drawer, so the cloud refuses to pair while one is open: close any left open
  // at the location the wizard picks (the first one).
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const owner = { authorization: `Bearer ${login.accessToken}` };
  const { locations } = await (await request.get(`${API}/locations`, { headers: owner })).json();
  await closeOpenDrawer(request, API, owner, locations[0].id);

  // The Relay side: a new box with its own key asks for a code.
  const { publicKey } = generateKeyPairSync('ed25519');
  const created = await (
    await request.post(`${API}/relay/pairing-requests`, {
      data: {
        publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
        version: '0.0.0',
        network: { lanAddresses: ['192.168.1.20'], latencyMs: 38 },
      },
    })
  ).json();
  const poll = async () =>
    (
      await request.post(`${API}/relay/pairing-requests/${created.requestId}/poll`, {
        data: { pollSecret: created.pollSecret },
      })
    ).json();
  expect(await poll()).toMatchObject({ status: 'pending' });

  await signIn(page);
  await page.goto('/devices');
  await page.getByRole('main').getByRole('link', { name: 'Pair a Relay' }).click();
  await expect(page.getByRole('list', { name: 'Steps' })).toContainText('Choose location');
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('button', { name: 'The Relay shows a code' }).click();
  await expect(
    page.getByRole('heading', { name: 'Enter the code shown on the Relay' }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pair Relay' })).toBeDisabled();

  // Typed in lower case, one box at a time; boxes move on by themselves.
  await page.getByLabel('Character 1').focus();
  await page.keyboard.type(created.code.toLowerCase());
  await expect(page.getByLabel('Character 6')).toHaveValue(created.code[5]);
  // An earlier run may have left a Relay here: replace it.
  const replace = page.getByRole('checkbox');
  if (await replace.isVisible()) await replace.check();
  await page.getByRole('button', { name: 'Pair Relay' }).click();

  await expect(page.getByRole('heading', { name: /Relay is paired with/ })).toBeVisible();
  const check = page.getByRole('region', { name: 'Network check' });
  await expect(check).toContainText('Relay reachable on LAN192.168.1.20');
  await expect(check).toContainText('Internet to Tably cloud38 ms');

  // The Relay collects its credential, once.
  const paired = await poll();
  expect(paired).toMatchObject({ status: 'paired', relay: { name: 'Relay' } });

  await page.getByRole('main').getByRole('link', { name: 'Done' }).click();
  const row = page.getByRole('row', { name: /Relay Venue service/ }).first();
  await expect(row).toContainText('Relay');
  // It has not checked in yet, so the header pill says its location is offline.
  const pill = page.getByRole('banner').getByRole('status');
  await expect(pill).toHaveText(/ offline$/);

  // Tidy up: revoke it, so the location is free for the next run.
  page.once('dialog', (d) => d.accept());
  await row.getByRole('button', { name: 'Revoke Relay' }).click();
  await expect(row).toContainText('Revoked');
  await page.reload();
  await expect(pill).toHaveCount(0);
});

test('Relay sync: changes the cloud could not apply are listed under Devices', async ({ page }) => {
  await signIn(page);
  await page.goto('/devices/sync');
  await expect(page.getByRole('heading', { name: 'Relay sync' })).toBeVisible();
  // The seeded venue has no quarantined changes (the API tests cover listing and retrying them).
  await expect(page.getByText('Every change from your Relays has been applied.')).toBeVisible();
});

test('Relay updates: versions per location, pilots, pause and resume', async ({ page }) => {
  await signIn(page);
  await page.goto('/devices');
  await page.getByRole('main').getByRole('link', { name: 'Relay updates' }).click();
  await expect(page.getByRole('heading', { name: 'Relay updates' })).toBeVisible();
  const row = page.getByRole('row', { name: /Camden High St/ });
  await expect(row).toBeVisible();
  // A run that stopped half-way may have left it a pilot.
  const remove = row.getByRole('button', { name: 'Remove Camden High St from pilots' });
  if (await remove.isVisible()) {
    await remove.click();
    await expect(remove).toBeHidden();
  }

  // Pilot first: the location gets new releases before the others.
  await row.getByRole('button', { name: 'Make Camden High St a pilot' }).click();
  await expect(row.getByText('Pilot', { exact: true })).toBeVisible();
  await expect(page.getByText('1 pilot location gets new releases first')).toBeVisible();

  await page.getByRole('button', { name: 'Pause updates' }).click();
  await expect(page.getByRole('alert')).toContainText('Updates are paused.');
  await page.getByRole('button', { name: 'Resume updates' }).click();
  await expect(page.getByRole('alert')).toBeHidden();

  // Back as it was for the other tests.
  await row.getByRole('button', { name: 'Remove Camden High St from pilots' }).click();
  await expect(row.getByRole('button', { name: 'Make Camden High St a pilot' })).toBeVisible();
});
