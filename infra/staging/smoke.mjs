// `./tably check`: signs in to HQ, takes one small sale from order to receipt and looks at a picture, against the running
// test copy. Runs inside the api container and talks to the web server directly, so it needs no Cloudflare sign-in.
// It never prints a password, PIN or token.
import http from 'node:http';

const { HQ_HOST, SHOP_HOST, POS_HOST, OWNER_PASSWORD, STAFF_PIN, DEVICE_TOKEN } = process.env;
const LOCATION = '019b2a00-0000-7000-8000-000000000003';
const STAFF = '019b2a00-0000-7000-8000-000000000032';

/** `through: false` = a request that Cloudflare Access did not let through. */
function ask(host, path, { method = 'GET', headers = {}, body, through = true } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: 'web',
        port: 8080,
        path,
        method,
        timeout: 15_000,
        headers: {
          host,
          ...(through ? { 'cf-access-jwt-assertion': 'checked-inside' } : {}),
          ...(body ? { 'content-length': Buffer.byteLength(body) } : {}),
          ...headers,
        },
      },
      (res) => {
        const parts = [];
        res.on('data', (d) => parts.push(d));
        res.on('end', () => {
          const bytes = Buffer.concat(parts);
          resolve({ status: res.statusCode, headers: res.headers, bytes, text: bytes.toString() });
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error(`${host}${path} did not answer in 15 s`)));
    req.on('error', reject);
    req.end(body);
  });
}

class Skip extends Error {}
function must(ok, what) {
  if (!ok) throw new Error(what);
}

async function api(method, path, { body, token, device } = {}) {
  const res = await ask(POS_HOST, `/api/v1${path}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(device ? { 'x-device-token': device } : {}),
    },
    body: body && JSON.stringify(body),
  });
  if (res.status >= 400) {
    const { code = '' } = JSON.parse(res.text || '{}').error ?? {};
    if (code === 'RELAY_OWNED') throw new Skip('this venue is run by a Relay now');
    if (['INVALID_PIN', 'PIN_LOCKED', 'DEVICE_UNAUTHORIZED'].includes(code))
      throw new Skip("Marco's PIN or the demo till was changed in HQ");
    throw new Error(`${method} ${path.replace(/[0-9a-f-]{36}/g, '…')}: ${res.status} ${code}`);
  }
  return res.headers['content-type']?.includes('json') ? JSON.parse(res.text) : res;
}

const steps = {
  'the front door is shut without a sign-in': async () => {
    for (const [host, path] of [
      [HQ_HOST, '/login'],
      [SHOP_HOST, '/'],
      [POS_HOST, '/terminal/'],
      [POS_HOST, '/api/v1/health'],
      [POS_HOST, '/api/v1/relay/snapshot'],
    ]) {
      const res = await ask(host, path, { through: false });
      must(res.status === 403, `${host}${path} answered ${res.status}, not 403`);
    }
    must((await ask('other.example', '/')).status === 404, 'an unknown name was answered');
  },

  'the API, the database and Redis answer': async () => {
    const health = await api('GET', '/health');
    must(health.status === 'ok', `health is ${health.status}`);
  },

  'the till and the kitchen screen open': async () => {
    for (const app of ['terminal', 'kds']) {
      const page = await ask(POS_HOST, `/${app}/`);
      must(page.status === 200 && page.text.includes('id="root"'), `/${app}/ did not open`);
      must(page.headers['x-robots-tag']?.includes('noindex'), 'the noindex header is missing');
      must(page.headers['cache-control'] === 'no-cache', `/${app}/ may be kept by a browser`);
      must(
        /rel="manifest"[^>]*use-credentials/.test(page.text),
        `/${app}/ asks for its manifest without the sign-in`,
      );
      const script = /src="(\/[^"]+\.js)"/.exec(page.text)[1];
      const js = await ask(POS_HOST, script);
      must(js.status === 200 && js.headers['cache-control'].includes('immutable'), script);
      must((await ask(POS_HOST, `/${app}/sw.js`)).status === 200, `/${app}/sw.js is missing`);
    }
  },

  'HQ signs in': async () => {
    const page = await ask(HQ_HOST, '/login');
    must(page.status === 200, `/login answered ${page.status}`);
    const res = await ask(HQ_HOST, '/login', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        origin: `https://${HQ_HOST}`,
      },
      body: new URLSearchParams({
        next: '/',
        email: 'owner@harbour.test',
        password: OWNER_PASSWORD,
      }).toString(),
    });
    if (res.status === 200) throw new Skip("the owner's password was changed in HQ");
    must(res.status === 302, `signing in answered ${res.status}`);
    const cookies = res.headers['set-cookie'] ?? [];
    must(
      cookies.some((c) => /^tably_session=/.test(c) && /Secure/i.test(c) && /HttpOnly/i.test(c)),
      'the sign-in cookie is not protected',
    );
    const home = await ask(HQ_HOST, '/', {
      headers: { cookie: cookies.map((c) => c.split(';')[0]).join('; ') },
    });
    must(home.status === 200 && home.text.includes('(TEST)'), `the dashboard: ${home.status}`);
  },

  'the storefront answers': async () => {
    const res = await ask(SHOP_HOST, '/no-such-restaurant');
    must(res.status === 404, `an unknown restaurant answered ${res.status}`);
  },

  'a sale goes from order to receipt, with a picture': async () => {
    const { accessToken: token } = await api('POST', '/auth/pin-login', {
      device: DEVICE_TOKEN,
      body: { membershipId: STAFF, pin: STAFF_PIN },
    });
    const menu = await api('GET', `/locations/${LOCATION}/menu`, { token });
    const items = menu.categories.flatMap((c) => c.items);
    const item = items.find((i) => i.modifierGroups.every((g) => g.minSelect === 0));
    must(item, 'the menu is empty');
    const pictured = items.find((i) => i.photoId);
    if (pictured) {
      const photo = await api('GET', `/photos/${pictured.photoId}?size=thumb`, {
        device: DEVICE_TOKEN,
      });
      must(photo.headers['content-type'] === 'image/webp' && photo.bytes.length > 100, 'photo');
    }
    let order = await api('POST', '/orders', {
      token,
      body: { locationId: LOCATION, type: 'takeaway', note: 'Check of the test copy' },
    });
    await api('POST', `/orders/${order.id}/lines`, { token, body: { menuItemId: item.id } });
    await api('POST', `/orders/${order.id}/send`, { token, body: {} });
    order = await api('GET', `/orders/${order.id}`, { token });
    must(order.balanceMinor > item.priceMinor, 'no sales tax was added');
    await api('POST', `/orders/${order.id}/payments`, {
      token,
      body: { method: 'card', amountMinor: order.balanceMinor, reference: 'TEST' },
    });
    const receipt = await api('GET', `/orders/${order.id}/receipt`, { token });
    must(receipt.totalMinor === order.totalMinor, 'the receipt shows another total');
    console.log(`     receipt: ${item.name}, $${(receipt.totalMinor / 100).toFixed(2)}`);
  },
};

let failed = 0;
for (const [name, run] of Object.entries(steps)) {
  try {
    await run();
    console.log(`  ok ${name}`);
  } catch (error) {
    if (error instanceof Skip) console.log(`  -- ${name}: left out, ${error.message}`);
    else {
      failed += 1;
      console.log(`  FAILED ${name}: ${error.message}`);
    }
  }
}
process.exit(failed ? 1 : 0);
