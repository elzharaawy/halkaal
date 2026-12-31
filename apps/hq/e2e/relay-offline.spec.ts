import { expect, test, type APIRequestContext } from '@playwright/test';
import { spawn, execSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { closeOpenDrawer } from './drawer';
import { E2E_CATEGORY, e2eMenu } from './menu';
import { purgeTime } from './purge';

/**
 * The terminal against a real Relay (not the cloud): the Relay is stopped in the middle of an order, the
 * tablet keeps taking orders, and when the Relay is started again everything arrives once, on the Relay and in
 * the cloud. A kitchen ticket its printer did not bring out is retried on the tablet. At the end HQ closes the Relay's drawer. The Relay is the real thing (its own SQLite file, paired with the real API through HQ's pairing
 * code); the tablet is the terminal build the Relay serves.
 */

const API_PORT = Number(process.env.E2E_API_PORT ?? 4000);
const API = `http://127.0.0.1:${API_PORT}/api/v1`;
const RELAY_PORT = Number(process.env.E2E_RELAY_PORT ?? 4110);
const RELAY = `http://127.0.0.1:${RELAY_PORT}`;
const TERMINAL_TOKEN = process.env.SEED_TERMINAL_TOKEN ?? 'dev-terminal-token';
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
const relayDir = path.resolve(import.meta.dirname, '../../relay');
const terminalDir = path.resolve(import.meta.dirname, '../../terminal');
const consoleDir = path.resolve(import.meta.dirname, '../../relay-console');

/** Void what was sent, then cancel: the way to close an unpaid order a test made (needs `orders:void`). */
async function clearOrder(
  request: APIRequestContext,
  base: string,
  headers: Record<string, string>,
  id: string,
) {
  try {
    const order = await (await request.get(`${base}/orders/${id}`, { headers })).json();
    let version = order.version as number;
    for (const line of order.lines.filter((l: { status: string }) => l.status !== 'void')) {
      const res = await request.delete(
        `${base}/orders/${id}/lines/${line.id}?version=${version}&reason=e2e`,
        { headers },
      );
      if (res.ok()) version = (await res.json()).version;
    }
    await request.post(`${base}/orders/${id}/cancel`, { headers, data: { version } });
  } catch {
    // Already closed, or gone: nothing to clean.
  }
}

/** The open orders this spec makes: at its own tables, and takeaways with nothing but E2E items on them. */
async function sweep(
  request: APIRequestContext,
  base: string,
  headers: Record<string, string>,
  locationId: string,
  tableIds: (string | undefined)[],
) {
  try {
    const floor = await (
      await request.get(`${base}/locations/${locationId}/floor`, { headers })
    ).json();
    const mine = (o: { lines: { name: string }[] }) =>
      o.lines.every((l) => l.name.startsWith('E2E '));
    const ids = [
      ...floor.tables
        .filter((t: { id: string }) => tableIds.includes(t.id))
        .map((t: { order: { id: string } | null }) => t.order?.id),
      ...floor.takeaways.filter(mine).map((o: { id: string }) => o.id),
    ].filter(Boolean) as string[];
    for (const id of ids) await clearOrder(request, base, headers, id);
  } catch {
    // The floor could not be read: leave it.
  }
}

test('the Relay stops mid-order: the tablet keeps ordering, and everything arrives once', async ({
  page,
  request,
}) => {
  test.setTimeout(360_000);
  page.setDefaultTimeout(60_000); // a control that cannot be reached fails here, not after five minutes
  const data = mkdtempSync(path.join(tmpdir(), 'tably-relay-e2e-'));
  let relay: ChildProcess | null = null;
  const output: string[] = [];
  const startRelay = async () => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
      cwd: relayDir,
      env: {
        ...process.env,
        NODE_ENV: 'development',
        RELAY_PORT: String(RELAY_PORT),
        RELAY_HOST: '127.0.0.1',
        RELAY_DB_PATH: path.join(data, 'relay.sqlite'),
        RELAY_API_URL: `http://127.0.0.1:${API_PORT}`,
        RELAY_TERMINAL_DIST: path.join(terminalDir, 'dist'),
        RELAY_CONSOLE_DIST: path.join(consoleDir, 'dist'),
        RELAY_SYNC_INTERVAL_MS: '1000',
        RELAY_PAIRING_POLL_MS: '500',
        RELAY_LAN_ADDRESS: '127.0.0.1',
        LOG_LEVEL: 'warn',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', (d: Buffer) => output.push(String(d)));
    child.stderr?.on('data', (d: Buffer) => output.push(String(d)));
    relay = child;
    await expect
      .poll(async () => (await fetch(`${RELAY}/health`).catch(() => null))?.ok ?? false, {
        message: `the Relay did not start:\n${output.join('')}`,
        timeout: 60_000,
      })
      .toBe(true);
  };
  const stopRelay = async () => {
    const child = relay;
    relay = null;
    if (!child || child.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      child.once('exit', () => resolve());
      child.kill();
    });
  };

  // The kitchen's printer: it keeps what it is sent and answers status questions with "all well".
  const paper: Buffer[] = [];
  const printer = createServer((socket) => {
    socket.on('error', () => undefined);
    socket.on('data', (d) => {
      paper.push(d as Buffer);
      if ((d as Buffer).includes(Buffer.from([0x10, 0x04]))) socket.write(Buffer.from([0x12]));
    });
  });
  await new Promise<void>((r) => printer.listen(0, '127.0.0.1', r));
  const printed = () => Buffer.concat(paper).toString('latin1');

  let relayDeviceId: string | null = null;
  const started = new Date();
  let marcoId = '';
  let owner: Record<string, string> = {};
  let locationId = '';
  const created: { tableId?: string; secondTableId?: string; managerId?: string } = {};
  // A second manager, with a PIN of six digits.
  const zoe = { name: `Zoe ${Date.now().toString(36)}`, pin: '975310' };
  const tablet = (staff?: string) => ({
    'x-device-token': TERMINAL_TOKEN,
    ...(staff ? { authorization: `Bearer ${staff}` } : {}),
  });
  const signInOnRelay = async (name: string, pin: string) => {
    const { staff } = await (
      await request.get(`${RELAY}/api/v1/terminal/staff`, { headers: tablet() })
    ).json();
    const person = staff.find((s: { displayName: string }) => s.displayName === name);
    const res = await request.post(`${RELAY}/api/v1/auth/pin-login`, {
      headers: tablet(),
      data: { membershipId: person.membershipId, pin },
    });
    return (await res.json()).accessToken as string;
  };

  try {
    // Our own menu, a table, and a free drawer (the Relay runs its own).
    const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
    owner = { authorization: `Bearer ${login.accessToken}` };
    const device = await (
      await request.get(`${API}/terminal/device`, { headers: { 'x-device-token': TERMINAL_TOKEN } })
    ).json();
    locationId = device.locationId;
    marcoId = (
      await (await request.get(`${API}/terminal/staff`, { headers: tablet() })).json()
    ).staff.find((s: { displayName: string }) => s.displayName === 'Marco Rossi').membershipId;
    await closeOpenDrawer(request, API, owner, locationId);
    const items = await e2eMenu(request, API, owner, locationId);
    const tableName = `OFF ${Date.now().toString(36)}`;
    const table = await (
      await request.post(`${API}/locations/${locationId}/tables`, {
        headers: owner,
        data: { name: tableName, area: 'Offline room', seats: 4, posX: 50, posY: 50 },
      })
    ).json();
    created.tableId = table.id;
    const second = await (
      await request.post(`${API}/locations/${locationId}/tables`, {
        headers: owner,
        data: { name: `${tableName} B`, area: 'Offline room', seats: 2, posX: 80, posY: 50 },
      })
    ).json();
    created.secondTableId = second.id;
    const hired = await request.post(`${API}/staff`, {
      headers: owner,
      data: { displayName: zoe.name, roleKey: 'manager', locationId, pin: zoe.pin },
    });
    expect(hired.ok(), await hired.text()).toBe(true);
    created.managerId = (await hired.json()).membershipId;

    // The tablet app and the console the Relay serves are the built ones.
    execSync('pnpm build', { cwd: terminalDir, stdio: 'ignore' });
    execSync('pnpm build', { cwd: consoleDir, stdio: 'ignore' });

    // A real Relay, paired with the real API: the code it shows is entered "in HQ" (the API).
    await startRelay();
    let code = '';
    await expect
      .poll(
        async () => {
          const status = await (await fetch(`${RELAY}/relay/status`)).json();
          code = status.pairing.status === 'unpaired' ? status.pairing.code : '';
          return code;
        },
        { timeout: 60_000 },
      )
      .not.toBe('');
    const claim = await request.post(`${API}/locations/${locationId}/relays`, {
      headers: owner,
      data: { code, replace: true },
    });
    expect(claim.ok(), await claim.text()).toBe(true);
    relayDeviceId = (await claim.json()).device.id;
    // It has the location's HQ copy (our table and menu) when it can sign staff in.
    await expect
      .poll(async () => (await (await fetch(`${RELAY}/relay/status`)).json()).hqData?.tables ?? 0, {
        timeout: 60_000,
      })
      .toBeGreaterThan(0);

    // The tablet: served by the Relay, paired with the seeded terminal's token, signed in as Marco.
    await page.addInitScript(
      (token) => localStorage.setItem('tably.deviceToken', token),
      TERMINAL_TOKEN,
    );
    await page.goto(`${RELAY}/terminal/`);
    await page.getByRole('button', { name: /Marco Rossi/ }).click();
    await page.getByRole('group', { name: 'Enter your PIN' }).focus();
    await page.keyboard.type('1234');
    await page.keyboard.press('Enter');
    // The clock screen once while the Relay answers: the tablet keeps its copy for working offline (phase 6 slice 3).
    await page.getByRole('button', { name: 'Clock in / out' }).click();
    await expect(
      page.getByRole('heading', { name: 'Marco, you are not clocked in' }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Floor' }).click();
    // The Relay's own drawer, opened on this tablet.
    await page.getByRole('button', { name: 'Cash drawer' }).click();
    await page.getByRole('button', { name: '$150', exact: true }).click();
    await page.getByRole('button', { name: 'Open drawer' }).click();
    await expect(page.getByRole('region', { name: 'Drawer' })).toContainText('$150.00');
    await page.getByRole('button', { name: /^Cash drawer · / }).click();
    await page.getByRole('tab', { name: 'Offline room' }).click();
    await page.getByRole('button', { name: `Table ${tableName}, free` }).click();
    await page.getByRole('button', { name: `Open table ${tableName}` }).click();
    await page.getByRole('button', { name: '2', exact: true }).click();
    await expect(page.getByRole('heading', { name: `Table ${tableName}` })).toBeVisible();

    const tile = (key: keyof typeof items) =>
      page.getByRole('button', { name: new RegExp(`^${items[key].name}`) });
    const order = page.getByRole('complementary', { name: 'Order' });
    await page.getByRole('tab', { name: E2E_CATEGORY, exact: true }).click();
    await tile('bruschetta').click();
    await expect(order.getByText(items.bruschetta.name)).toBeVisible();
    // Numbered by the Relay.
    await expect(page.getByText(/^#\d+ · Marco/)).toBeVisible();

    // ── The Relay stops, in the middle of the order ───────────────────────────
    await stopRelay();
    await tile('espresso').click();
    await expect(order.getByText(items.espresso.name)).toBeVisible();
    const offline = page.getByRole('status').filter({ hasText: 'Working offline' });
    await expect(offline).toBeVisible();
    await tile('lasagne').click();
    await expect(order.getByText(items.lasagne.name)).toBeVisible();
    // Paying waits for the Relay, and so does moving, joining and handing over.
    await expect(page.getByRole('button', { name: /^Pay / })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Move or hand over' })).toBeDisabled();
    await page.getByRole('button', { name: /Send to kitchen \(3\)/ }).click();
    await expect(page.getByRole('button', { name: /^Send to kitchen/ })).toBeDisabled();

    // The bruschetta is given free, with Ana's PIN: checked once the Relay is back.
    const approve = page.getByRole('dialog', { name: 'Manager approval needed' });
    await order.getByRole('button', { name: new RegExp(items.bruschetta.name) }).click();
    await page.getByRole('button', { name: 'Give free' }).click();
    await approve.getByRole('radio', { name: 'Long wait' }).click();
    await approve.getByRole('group', { name: 'Ana Costa (Manager) PIN' }).focus();
    await page.keyboard.type('4321');
    await expect(approve).toContainText('the PIN is checked when the Relay is back');
    await approve.getByRole('button', { name: 'Approve and give free' }).click();
    await expect(order.getByText('Complimentary', { exact: true })).toBeVisible();

    // The rest of the bill is given free with a wrong PIN: it stays open here until the Relay has checked it.
    await page.getByRole('button', { name: 'Give the whole bill free' }).click();
    await approve.getByRole('radio', { name: 'Regular guest' }).click();
    await approve.getByRole('group', { name: 'Ana Costa (Manager) PIN' }).focus();
    await page.keyboard.type('9999');
    await approve.getByRole('button', { name: 'Approve and give free' }).click();
    await expect(order.getByRole('note')).toContainText('PIN that has not been checked yet');
    await expect(page.getByRole('button', { name: /^Close bill/ })).toBeDisabled();

    // A second order, a takeaway, started while it is down.
    await page.getByRole('button', { name: 'Floor' }).click();
    await page.getByRole('button', { name: 'Takeaway', exact: true }).click();
    await page.getByRole('button', { name: 'Start order' }).click();
    await expect(page.getByRole('heading', { name: 'Takeaway', exact: true })).toBeVisible();
    // Twelve at once, found by name: the search and the pad need no Relay.
    await page.getByRole('searchbox', { name: 'Find an item' }).fill('e2e tira');
    const keys = page.getByRole('group', { name: 'Quantity pad' });
    for (const key of ['1', '2'])
      await keys.getByRole('button', { name: key, exact: true }).click();
    await tile('tiramisu').click();
    await expect(
      order.getByRole('button', { name: new RegExp(`^12× ${items.tiramisu.name}`) }),
    ).toBeVisible();
    await expect(keys.getByRole('status')).toHaveText('1×');
    if (process.env.SIDEBAR_SHOTS)
      await page.screenshot({ path: path.join(process.env.SIDEBAR_SHOTS, 'offline-search.png') });
    await expect(offline).toContainText('changes waiting');
    // An expense from the drawer is kept too; counting it needs the Relay.
    await page.getByRole('button', { name: 'Floor' }).click();
    await page.getByRole('button', { name: 'Cash drawer' }).click();
    await expect(page.getByRole('button', { name: 'Close shift' })).toBeDisabled();
    await page.getByRole('button', { name: 'Cash out' }).click();
    const pad = page.getByRole('group', { name: 'Amount keypad' });
    for (const key of ['1', '2']) await pad.getByRole('button', { name: key, exact: true }).click();
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByRole('radio', { name: 'Repairs and maintenance' }).click();
    await page.getByRole('button', { name: 'Next' }).click();
    // Approved offline with a PIN of six digits.
    await approve.getByRole('radio', { name: zoe.name }).click();
    await approve.getByRole('group', { name: `${zoe.name} (Manager) PIN` }).focus();
    await page.keyboard.type(zoe.pin);
    await approve.getByRole('button', { name: 'Record expense' }).click();
    const paidOut = 'Paid out (Expense: Repairs and maintenance)−$12.00';
    await expect(page.getByRole('region', { name: 'Drawer' })).toContainText(paidOut);
    await page.getByRole('button', { name: /^Cash drawer · / }).click();
    // Clocking in still works: kept on the tablet with its time, sent when the Relay is back.
    await page.getByRole('button', { name: 'Clock in / out' }).click();
    await page.getByRole('button', { name: /^Clock in at / }).click();
    await expect(page.getByRole('heading', { name: /^Clocked in since / })).toBeVisible();
    await expect(
      page.getByRole('status').filter({ hasText: 'Saved on this tablet' }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Floor' }).click();

    // ── The Relay is back ────────────────────────────────────────────────────
    const backAt = Date.now();
    await startRelay();
    await expect(offline).toBeHidden({ timeout: 60_000 });
    await expect(page.getByRole('status').filter({ hasText: 'Sending' })).toBeHidden({
      timeout: 60_000,
    });
    await expect(page.getByRole('alert').filter({ hasText: 'Not saved' })).toHaveCount(0);

    // The wrong PIN: the tablet says who, where and how much, and only a manager's PIN takes it away.
    const owed = 2_505; // espresso and lasagne with tax; the bruschetta was given free with the right PIN
    const refused = page.getByRole('alert', { name: 'Refused manager PIN' });
    await expect(refused).toContainText(`$25.05 · table ${tableName} · Marco Rossi`);
    await expect(refused).toContainText('the bill is still open and unpaid');
    // The floor says so too, at once.
    for (const part of [
      page.getByRole('complementary', { name: 'My tables' }),
      page.getByRole('region', { name: 'Floor plan' }),
    ])
      await expect(part.getByText('$25.05')).toBeVisible({ timeout: 4_000 });
    if (process.env.SIDEBAR_SHOTS)
      await page.screenshot({ path: path.join(process.env.SIDEBAR_SHOTS, 'pin-refused.png') });
    // HQ has its own, on every page.
    const hq = await page.context().newPage();
    await hq.goto('/login');
    await hq.getByLabel('Email').fill(OWNER.email);
    await hq.getByLabel('Password').fill(OWNER.password);
    await hq.getByRole('button', { name: 'Sign in' }).click();
    const inHq = hq
      .getByRole('alert', { name: 'Refused manager PIN' })
      .filter({ hasText: tableName });
    await expect(inHq).toContainText(`$25.05 · table ${tableName} · Marco Rossi`, {
      timeout: 45_000,
    });
    if (process.env.SIDEBAR_SHOTS)
      await hq.screenshot({ path: path.join(process.env.SIDEBAR_SHOTS, 'pin-refused-hq.png') });
    await inHq.getByRole('button', { name: 'Mark as seen' }).click();
    await expect(inHq).toBeHidden();
    await hq.reload();
    await expect(hq.getByRole('main')).toBeVisible();
    await expect(inHq).toBeHidden();
    await hq.close();
    // Seen in HQ is not seen on the floor.
    await expect(refused).toBeVisible();
    await refused.getByRole('button', { name: 'Manager has seen it' }).click();
    await approve.getByRole('group', { name: 'Ana Costa (Manager) PIN' }).focus();
    await page.keyboard.type('4321');
    await approve.getByRole('button', { name: 'I have seen it' }).click();
    await expect(refused).toBeHidden();

    // The Relay has each order and each item once, in the order they were made, numbered by the Relay.
    const marco = await signInOnRelay('Marco Rossi', '1234');
    const floor = await (
      await request.get(`${RELAY}/api/v1/locations/${locationId}/floor`, { headers: tablet(marco) })
    ).json();
    const seated = floor.tables.find((t: { id: string }) => t.id === table.id).order;
    expect(seated.orderNumber).toBeGreaterThan(0);
    const onRelay = async (id: string) =>
      await (await request.get(`${RELAY}/api/v1/orders/${id}`, { headers: tablet(marco) })).json();
    const tableOrder = await onRelay(seated.id);
    const names = (o: { lines: { name: string }[] }) => o.lines.map((l) => l.name);
    expect(names(tableOrder)).toEqual(
      expect.arrayContaining([items.bruschetta.name, items.espresso.name, items.lasagne.name]),
    );
    expect(tableOrder.lines).toHaveLength(3);
    expect(tableOrder).toMatchObject({ status: 'open', paidMinor: 0, balanceMinor: owed });
    expect(new Set(tableOrder.lines.map((l: { id: string }) => l.id)).size).toBe(3);
    expect(tableOrder.lines.map((l: { status: string }) => l.status)).toEqual([
      'sent',
      'sent',
      'sent',
    ]);
    const takeaways = floor.takeaways.filter((o: { lines: { name: string }[] }) =>
      names(o).includes(items.tiramisu.name),
    );
    expect(takeaways).toHaveLength(1);
    expect(takeaways[0].lines).toMatchObject([{ quantity: 12 }]);
    expect(takeaways[0].orderNumber).toBeGreaterThan(0);
    expect(takeaways[0].orderNumber).not.toBe(seated.orderNumber);

    // The free bruschetta and the expense reached the Relay once, approved by Ana, at the tablet's time.
    const free = tableOrder.lines.find((l: { name: string }) => l.name === items.bruschetta.name);
    expect(free).toMatchObject({
      grossMinor: 0,
      comps: [{ quantity: 1, byName: 'Marco Rossi', approvedByName: 'Ana Costa' }],
    });
    const { shift } = await (
      await request.get(`${RELAY}/api/v1/locations/${locationId}/shift`, { headers: tablet(marco) })
    ).json();
    expect(shift.movements).toHaveLength(1);
    expect(shift.movements[0]).toMatchObject({ amountMinor: 1_200, approvedByName: zoe.name });
    expect(Date.parse(shift.movements[0].createdAt)).toBeLessThan(backAt);
    // And the cloud posts the expense once.
    await expect
      .poll(
        async () => {
          const seen = await (
            await request.get(`${API}/locations/${locationId}/shift`, { headers: owner })
          ).json();
          return seen.shift?.movements?.map((m: { id: string }) => m.id);
        },
        { timeout: 60_000 },
      )
      .toEqual([shift.movements[0].id]);

    // Times are when it happened on the tablet, not when the Relay heard: the kitchen send and the takeaway were
    // all made before the Relay was started again.
    for (const line of tableOrder.lines.filter(
      (l: { name: string }) => l.name !== items.bruschetta.name,
    ))
      expect(Date.parse(line.sentAt)).toBeLessThan(backAt);
    expect(Date.parse(takeaways[0].openedAt)).toBeLessThan(backAt);

    // The clock-in reached the Relay once, at the time Marco clocked in on the tablet.
    const clock = await (
      await request.get(`${RELAY}/api/v1/terminal/clock`, { headers: tablet(marco) })
    ).json();
    expect(clock.open.jobRoleName).toBe('Server');
    expect(Date.parse(clock.open.clockedInAt)).toBeLessThan(backAt);
    expect(clock.today).toHaveLength(1);

    // The tablet shows the Relay's numbers and its own copy agrees.
    await page.getByRole('button', { name: new RegExp(`^Table ${tableName}, open order`) }).click();
    await expect(page.getByText(new RegExp(`^#${seated.orderNumber} · Marco`))).toBeVisible();
    await expect(order.getByText(items.lasagne.name)).toBeVisible();

    // And the cloud gets them once the Relay has synced (events apply once: same ids, same lines).
    const inCloud = async (id: string) => {
      const res = await request.get(`${API}/orders/${id}`, { headers: owner });
      return res.ok() ? await res.json() : null;
    };
    await expect
      .poll(async () => (await inCloud(seated.id))?.lines?.length ?? 0, { timeout: 60_000 })
      .toBe(3);
    await expect
      .poll(async () => (await inCloud(takeaways[0].id))?.lines?.length ?? 0, { timeout: 60_000 })
      .toBe(1);

    // The kitchen gets a printer after the ticket was sent. Marco prints the ticket: it never came out, so the paper
    // says PRINTED LATE. Once more: now it is a REPRINT. The bill stays as it was, and HQ lists both.
    const venueOf = async () =>
      (await (await request.get(`${API}/printers`, { headers: owner })).json()).locations.find(
        (l: { locationId: string }) => l.locationId === locationId,
      );
    await expect
      .poll(async () => (await venueOf()).relay?.manageable, { timeout: 60_000 })
      .toBe(true);
    const kitchen = (await venueOf()).stations.find(
      (s: { name: string }) => s.name === 'Kitchen',
    ).id;
    const setUp = await request.post(`${API}/locations/${locationId}/printers`, {
      headers: owner,
      data: {
        name: 'Pass',
        host: '127.0.0.1',
        port: (printer.address() as AddressInfo).port,
        stationIds: [kitchen],
        receipts: true,
      },
    });
    expect(setUp.ok(), await setUp.text()).toBe(true);
    await expect.poll(async () => (await venueOf()).printers.length, { timeout: 60_000 }).toBe(1);
    const again = async (why: string, answer: string) => {
      await order.getByRole('button', { name: new RegExp(items.lasagne.name) }).click();
      await page.getByRole('button', { name: 'Print again' }).click();
      const dialog = page.getByRole('dialog', { name: 'Print the ticket again' });
      await expect(dialog).toContainText(`1 × ${items.lasagne.name}`);
      await dialog.getByRole('radio', { name: why }).click();
      if (process.env.SIDEBAR_SHOTS)
        await page.screenshot({ path: path.join(process.env.SIDEBAR_SHOTS, 'print-again.png') });
      await dialog.getByRole('button', { name: 'Print again' }).click();
      await expect(page.getByText(answer)).toBeVisible();
    };
    await again('Printer problem', 'Printed late: Pass');
    await expect.poll(printed, { timeout: 30_000 }).toContain('PRINTED LATE');
    expect(printed()).not.toContain('REPRINT');
    await again('Ticket lost', 'Printed again: Pass');
    await expect.poll(printed, { timeout: 30_000 }).toContain('REPRINT');
    expect(await onRelay(seated.id)).toMatchObject({
      balanceMinor: owed,
      lines: tableOrder.lines.map((l: { id: string; quantity: number }) => ({
        id: l.id,
        quantity: l.quantity,
      })),
    });
    // The bill before payment, from the same printer: NOT PAID, what is due, and the table shows it was asked for.
    await order.getByRole('button', { name: 'Print bill' }).click();
    const bill = page.getByRole('article', { name: 'Bill' });
    await expect(bill).toContainText('NOT PAID');
    await expect(bill).toContainText('Balance due$25.05');
    await page.getByRole('button', { name: 'Print', exact: true }).click();
    await expect(page.getByText('Sent to Pass')).toBeVisible();
    await expect.poll(printed, { timeout: 30_000 }).toMatch(/NOT PAID\n/);
    expect(printed()).toMatch(/Balance due +\$25\.05/);
    if (process.env.SIDEBAR_SHOTS)
      await page.screenshot({ path: path.join(process.env.SIDEBAR_SHOTS, 'relay-bill.png') });
    await page.getByRole('button', { name: 'Bill', exact: true }).click();
    await expect(order.getByText('Bill requested')).toBeVisible();
    const report = await page.context().newPage();
    await report.setViewportSize({ width: 1280, height: 900 });
    const listed = report
      .getByRole('region', { name: 'Every ticket' })
      .getByRole('row')
      .filter({ hasText: tableName });
    await expect
      .poll(async () => (await report.goto('/reports/operations/reprints'), await listed.count()), {
        timeout: 60_000,
      })
      .toBe(2);
    await expect(listed.filter({ hasText: 'Printer problem' })).toContainText('Printed late');
    await expect(listed.filter({ hasText: 'Ticket lost' })).toContainText('Reprint');
    await expect(listed.filter({ hasText: 'Marco Rossi' })).toHaveCount(2);
    if (process.env.SIDEBAR_SHOTS)
      await report.screenshot({ path: path.join(process.env.SIDEBAR_SHOTS, 'reprints.png') });
    await report.close();

    // HQ sees Marco on now once the Relay has synced; then he clocks out on the Relay and the cloud has that too.
    const onNow = async () =>
      (
        await (
          await request.get(`${API}/locations/${locationId}/on-now`, { headers: owner })
        ).json()
      ).people.find((p: { entryId: string }) => p.entryId === clock.open.entryId) ?? null;
    await expect
      .poll(async () => (await onNow())?.clockedInAt, { timeout: 60_000 })
      .toBe(clock.open.clockedInAt);
    const out = await request.post(`${RELAY}/api/v1/terminal/clock-out`, {
      headers: tablet(marco),
      data: {},
    });
    expect(out.ok(), await out.text()).toBe(true);
    await expect
      .poll(async () => (await onNow())?.clockedOutAt ?? null, { timeout: 60_000 })
      .not.toBeNull();

    const cloudOrder = await inCloud(seated.id);
    expect(cloudOrder.orderNumber).toBe(seated.orderNumber);
    expect(cloudOrder.lines.map((l: { id: string }) => l.id).sort()).toEqual(
      tableOrder.lines.map((l: { id: string }) => l.id).sort(),
    );

    // Tables and waiters on the Relay: the bill goes to another table, one espresso's bill is made and joined back, and Ana
    // takes it over. The cloud gets all of it: same lines, same total, and who did what.
    await page.getByRole('button', { name: 'Move or hand over' }).click();
    const move = page.getByRole('dialog');
    await move.getByRole('button', { name: /^Move to another table/ }).click();
    await move.getByRole('button', { name: new RegExp(`^${tableName} B`) }).click();
    await move.getByRole('button', { name: `Move to ${tableName} B` }).click();
    await expect(page.getByRole('heading', { name: `Table ${tableName} B` })).toBeVisible();
    await page.getByRole('button', { name: 'Move or hand over' }).click();
    await move.getByRole('button', { name: /^Move some items/ }).click();
    await move.getByRole('button', { name: `More: ${items.espresso.name}` }).click();
    await move
      .getByRole('group', { name: 'Free tables' })
      .getByRole('button', { name: new RegExp(`^${tableName}\\D*4 seats`) })
      .click();
    await move.getByRole('button', { name: `Move 1 item to ${tableName}` }).click();
    await expect(order.getByRole('status')).toContainText(`Moved 1 item to table ${tableName}`);
    await expect(order.getByText(items.espresso.name)).toHaveCount(0);
    await page.getByRole('button', { name: 'Move or hand over' }).click();
    await move.getByRole('button', { name: /^Hand over/ }).click();
    await move.getByRole('button', { name: /^Ana Costa/ }).click();
    await move.getByRole('button', { name: 'Hand over to Ana' }).click();
    await expect(order.getByRole('status')).toHaveText('This is Ana Costa’s bill now');
    const relayFloor = await (
      await request.get(`${RELAY}/api/v1/locations/${locationId}/floor`, { headers: tablet(marco) })
    ).json();
    const espresso = relayFloor.tables.find((t: { id: string }) => t.id === table.id).order;
    const [from, into] = [await onRelay(espresso.id), await onRelay(seated.id)];
    expect(from.totalMinor + into.totalMinor).toBe(owed);
    const back = await request.post(`${RELAY}/api/v1/orders/${from.id}/merge`, {
      headers: tablet(marco),
      data: {
        id: randomUUID(),
        toOrderId: into.id,
        version: from.version,
        toVersion: into.version,
      },
    });
    expect(back.ok(), await back.text()).toBe(true);
    await expect
      .poll(async () => (await inCloud(from.id))?.mergedInto?.orderId, { timeout: 60_000 })
      .toBe(seated.id);
    const movedOrder = await inCloud(seated.id);
    expect(movedOrder).toMatchObject({
      tableName: `${tableName} B`,
      openedByName: 'Marco Rossi',
      serverName: 'Ana Costa',
      balanceMinor: owed,
    });
    expect(movedOrder.lines.map((l: { name: string }) => l.name).sort()).toEqual(
      names(tableOrder).sort(),
    );
    const { timeline } = await (
      await request.get(`${API}/orders/${seated.id}/details`, { headers: owner })
    ).json();
    expect(timeline.map((e: { title: string }) => e.title)).toEqual(
      expect.arrayContaining([
        `Moved to table ${tableName} B`,
        `Items moved to #${from.orderNumber}`,
        `Bill #${from.orderNumber} joined this one`,
        'Handed over to Ana Costa',
      ]),
    );

    // On the venue PC with its Wi-Fi off the browser says it is offline, but the Relay is this same PC: the till works,
    // and so does the console.
    const desk = await page.context().newPage();
    await desk.setViewportSize({ width: 1440, height: 900 });
    await desk.addInitScript(() =>
      Object.defineProperty(Navigator.prototype, 'onLine', { get: () => false }),
    );
    await desk.goto(`${RELAY}/terminal/`);
    await desk.getByRole('button', { name: /Marco Rossi/ }).click();
    await desk.getByRole('group', { name: 'Enter your PIN' }).focus();
    await desk.keyboard.type('1234');
    await desk.keyboard.press('Enter');
    await expect(desk.getByRole('region', { name: 'Floor plan' })).toBeVisible();
    await expect(desk.getByText('Relay offline')).toHaveCount(0);
    await expect(desk.getByText('The internet is down')).toHaveCount(0);

    await desk.goto(`${RELAY}/console/sync`);
    await desk.getByRole('button', { name: zoe.name }).click();
    await desk.getByRole('group', { name: /PIN/ }).focus();
    await desk.keyboard.type(zoe.pin); // six digits: nothing left to wait for
    await expect(desk.getByRole('heading', { name: 'Sync', exact: true })).toBeVisible();
    await desk.getByRole('tab', { name: /^Sent/ }).click();
    const changes = desk.getByRole('table', { name: 'Changes' });
    await expect(changes).toContainText('order.opened');
    await expect(changes).toContainText('Synced');
    const consoleShot = async (name: string) => {
      const dir = process.env.SIDEBAR_SHOTS;
      if (dir) await desk.screenshot({ path: path.join(dir, `console-${name}.png`) });
    };
    await consoleShot('sync');
    await desk.getByRole('link', { name: 'Software' }).click();
    await expect(desk.getByRole('region', { name: 'This Relay' })).toContainText('Version');
    await consoleShot('software');
    await desk.getByRole('link', { name: 'Logs' }).click();
    await expect(desk.getByRole('table', { name: 'Log' })).toBeVisible();
    await expect(desk.getByRole('main')).not.toContainText(zoe.pin);
    await consoleShot('logs');
    await desk.close();

    // A failed print: the kitchen's printer is off when Marco sends a takeaway. A print is given up after 15 minutes, which
    // are over for this one while the Relay is stopped.
    const printerPort = (printer.address() as AddressInfo).port;
    await new Promise((r) => printer.close(r));
    await page.getByRole('button', { name: 'Floor' }).click();
    const failed = page.getByRole('button', { name: /^Failed prints/ });
    await expect(failed).toHaveCount(0);
    await page.getByRole('button', { name: 'Takeaway', exact: true }).click();
    await page.getByRole('button', { name: 'Start order' }).click();
    await page.getByRole('tab', { name: E2E_CATEGORY, exact: true }).click();
    await tile('bruschetta').click();
    await page.getByRole('button', { name: /Send to kitchen \(1\)/ }).click();
    await expect(order.getByRole('status')).toHaveText('Sent 1 item to the kitchen');
    const heading = await page.getByText(/^#\d+ · Marco/).textContent();
    const takeawayNumber = Number(/#(\d+)/.exec(heading ?? '')![1]);
    await stopRelay();
    // Cut off from the Relay the kitchen's word stays as it was last heard, and cannot be answered.
    await expect(order.getByText('this is what the kitchen last said')).toBeVisible({
      timeout: 30_000,
    });
    const file = new DatabaseSync(path.join(data, 'relay.sqlite'));
    const aged = file
      .prepare(
        `UPDATE print_jobs SET created_at = created_at - 16 * 60000 WHERE status = 'pending' AND kind = 'kitchen'`,
      )
      .run();
    file.close();
    expect(Number(aged.changes)).toBe(1);
    await startRelay();
    await page.getByRole('button', { name: 'Floor' }).click();
    await expect(failed).toHaveText('Failed prints (1)', { timeout: 60_000 });
    await failed.click();
    const failedList = page.getByRole('list', { name: 'Failed prints' });
    await expect(failedList).toContainText(`Kitchen ticket #${takeawayNumber} Kitchen`);
    await expect(failedList).toContainText('Pass');
    await expect(failedList).toContainText('The printer did not answer');
    if (process.env.SIDEBAR_SHOTS)
      await page.screenshot({
        path: path.join(process.env.SIDEBAR_SHOTS, 'till-failed-prints.png'),
      });
    // The printer is on again. Two tills retry it at the same moment: it comes out once.
    await new Promise<void>((r) => printer.listen(printerPort, '127.0.0.1', r));
    paper.length = 0;
    const retry = `${RELAY}/api/v1/locations/${locationId}/failed-prints`;
    const { prints } = await (await request.get(retry, { headers: tablet(marco) })).json();
    const [, other] = await Promise.all([
      failedList.getByRole('button', { name: /^Retry/ }).click(),
      request.post(`${retry}/retry`, {
        headers: tablet(marco),
        data: { ids: prints.map((p: { id: string }) => p.id) },
      }),
    ]);
    expect(other.ok(), await other.text()).toBe(true);
    await expect(page.getByText('Everything came out.')).toBeVisible();
    await expect.poll(printed, { timeout: 30_000 }).toContain('PRINTED LATE');
    await new Promise((r) => setTimeout(r, 3_000)); // a second one would come out behind it
    expect(printed().split('PRINTED LATE')).toHaveLength(2);
    expect(printed()).toContain(items.bruschetta.name);
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(failed).toHaveCount(0);
    const reprints = await page.context().newPage();
    await reprints.setViewportSize({ width: 1280, height: 900 });
    const late = reprints
      .getByRole('region', { name: 'Every ticket' })
      .getByRole('row')
      .filter({ hasText: `#${takeawayNumber}` });
    await expect
      .poll(async () => (await reprints.goto('/reports/operations/reprints'), await late.count()), {
        timeout: 60_000,
      })
      .toBe(1);
    await expect(late).toContainText('Printed late');
    await expect(late).toContainText('Marco Rossi');
    await reprints.close();

    // Cash control on the Relay: Ana's cashier screen shows no total until Show, then HQ closes this Relay's drawer. The
    // Relay does the closing, so the tablet, the Relay and the cloud all have the same count.
    await page.getByRole('button', { name: /^Lock the terminal/ }).click();
    await page.getByRole('button', { name: /Ana Costa/ }).click();
    await page.getByRole('group', { name: 'Enter your PIN' }).focus();
    await page.keyboard.type('4321');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Cashier', exact: true }).click();
    const till = page.getByRole('region', { name: 'Open shift' });
    await expect(till).toContainText('Opening float$150.00');
    await expect(till).not.toContainText('$138.00');
    await page.getByRole('button', { name: 'Show totals' }).click();
    await expect(till).toContainText('Should be in the drawer$138.00');
    await expect(page.getByRole('region', { name: 'Bills not paid' })).toContainText('$25.05');
    const live = await page.context().newPage();
    await live.setViewportSize({ width: 1440, height: 900 });
    await live.goto(`/shifts?location=${locationId}`);
    await live.getByRole('button', { name: 'Close drawer…' }).click();
    const closing = live.getByRole('dialog', { name: /^Close the drawer at / });
    await expect(closing).toContainText('Should be in the drawer$138.00');
    await expect(closing).toContainText('The Relay at the venue closes it');
    await closing.getByLabel('Cash counted').fill('137.00');
    await expect(closing).toContainText('$1.00 short');
    await closing.getByLabel('Reason').fill('Nobody at the till');
    await closing.getByRole('button', { name: 'Close drawer' }).click();
    await expect(closing).toBeHidden();
    const lastShift = live.getByRole('table', { name: 'Past shifts' }).getByRole('row').nth(1);
    await expect(lastShift).toContainText('Closed in HQ: Nobody at the till', { timeout: 60_000 });
    await expect(lastShift).toContainText('$137.00');
    if (process.env.SIDEBAR_SHOTS)
      await live.screenshot({
        path: path.join(process.env.SIDEBAR_SHOTS, 'hq-relay-shift-closed.png'),
      });
    await live.close();
    // The Relay closed its own drawer, and the tablet knows.
    const drawerAt = async (base: string, headers: Record<string, string>) =>
      (await (await request.get(`${base}/locations/${locationId}/shift`, { headers })).json())
        .shift;
    expect(await drawerAt(`${RELAY}/api/v1`, tablet(marco))).toBeNull();
    expect(await drawerAt(API, owner)).toBeNull();
    await expect(till).toContainText('No drawer open', { timeout: 30_000 });
    const z = await (
      await request.get(`${RELAY}/api/v1/shifts/${shift.id}/report`, {
        headers: tablet(await signInOnRelay('Ana Costa', '4321')),
      })
    ).json();
    expect(z.shift).toMatchObject({
      status: 'closed',
      countedMinor: 13_700,
      differenceMinor: -100,
      closedByName: 'Olivia Harbour',
    });

    // Tidy up through the Relay (a manager voids what was sent), then let the cloud see it.
    const ana = await signInOnRelay('Ana Costa', '4321');
    for (const id of [seated.id, takeaways[0].id]) {
      const o = await onRelay(id);
      let version = o.version as number;
      for (const line of o.lines) {
        const res = await request.delete(
          `${RELAY}/api/v1/orders/${id}/lines/${line.id}?version=${version}&reason=e2e`,
          { headers: tablet(ana) },
        );
        version = (await res.json()).version;
      }
      const cancelled = await request.post(`${RELAY}/api/v1/orders/${id}/cancel`, {
        headers: tablet(ana),
        data: { version },
      });
      expect(cancelled.ok(), await cancelled.text()).toBe(true);
    }
    for (const id of [seated.id, takeaways[0].id])
      await expect.poll(async () => (await inCloud(id))?.status, { timeout: 60_000 }).toBe('void');
  } finally {
    // Clean up whatever the test got to, even when it failed half-way: the orders it opened (on the Relay, once
    // its queue has arrived, and then in the cloud), the Relay's claim on the location, and the table.
    if (relayDeviceId) {
      try {
        if (!relay) await startRelay();
        const queued = async () =>
          (await (await fetch(`${RELAY}/relay/status`)).json()).sync?.pending ?? 1;
        await expect.poll(queued, { timeout: 60_000 }).toBe(0);
        const ana = await signInOnRelay('Ana Costa', '4321');
        await closeOpenDrawer(request, `${RELAY}/api/v1`, tablet(ana), locationId);
        await sweep(request, `${RELAY}/api/v1`, tablet(ana), locationId, [
          created.tableId,
          created.secondTableId,
        ]);
        await expect.poll(queued, { timeout: 60_000 }).toBe(0);
      } catch {
        // Best effort: the cloud sweep below still runs.
      }
    }
    await stopRelay();
    await new Promise((r) => printer.close(r));
    if (relayDeviceId)
      await request.delete(`${API}/devices/${relayDeviceId}`, { headers: owner }).catch(() => null);
    // The location is the cloud's again: anything of ours still open there (or left by an earlier failed run).
    if (locationId)
      await sweep(request, API, owner, locationId, [created.tableId, created.secondTableId]);
    for (const id of [created.tableId, created.secondTableId])
      if (id)
        await request
          .patch(`${API}/tables/${id}`, { headers: owner, data: { isActive: false } })
          .catch(() => null);
    if (created.managerId)
      await request
        .patch(`${API}/staff/${created.managerId}`, { headers: owner, data: { isActive: false } })
        .catch(() => null);
    if (marcoId) await purgeTime(marcoId, started);
    rmSync(data, { recursive: true, force: true });
  }
});
