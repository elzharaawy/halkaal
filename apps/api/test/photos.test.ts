import { schema } from '@tably/db/pg';
import { DEFAULT_RECEIPT_FOOTER, type PosMenu, type Receipt } from '@tably/domain';
import { count, eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/db';
import { toDots } from '../src/photos';
import { bearer, createTestApp, loginAs, ORG_A, ORG_B, resetDatabase, STAFF_PIN } from './helpers';

// Pictures people upload (menu photos, the receipt logo): only real ones, drawn again, seen only where they belong. And
// Settings > Receipts, down to the receipt itself.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let burger: string;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
const { business: biz, location: loc } = ORG_A.ids;
const PASSWORD = 'member-password-1';

beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
});

const api = (
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  token: string,
  payload?: unknown,
) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: bearer(token),
    payload: payload as never,
  });
async function ok(res: ReturnType<typeof api>, status = 200) {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
}
async function fails(res: ReturnType<typeof api>, status: number, code?: string) {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  if (code) expect(r.json().error.code).toBe(code);
}

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const tax = await ok(
    api('POST', `/businesses/${biz}/tax-categories`, owner, { name: 'Tax', ratePpm: 88_750 }),
    201,
  );
  const cat = await ok(
    api('POST', `/businesses/${biz}/menu-categories`, owner, { name: 'Mains' }),
    201,
  );
  const item = await ok(
    api('POST', `/businesses/${biz}/menu-items`, owner, {
      categoryId: cat.id,
      taxCategoryId: tax.id,
      name: 'Burger',
      basePriceMinor: 1200,
    }),
    201,
  );
  expect(item.photoId).toBeNull();
  burger = item.id;
});

const picture = (width: number, height: number, background = '#c04020') =>
  sharp({ create: { width, height, channels: 3, background } });
const b64 = (b: Buffer) => ({ photo: b.toString('base64') });
const photoOf = (id: string, token: string, size = 'thumb') =>
  ctx.app.inject({ url: `/api/v1/photos/${id}?size=${size}`, headers: bearer(token) });
const stored = async () => (await owners.db.select({ n: count() }).from(schema.photos))[0]!.n;

async function member(roleKey: string, name: string, locationId?: string) {
  const email = `${name}@alpha.test`;
  await ok(
    api('POST', '/staff', owner, {
      displayName: name,
      roleKey,
      email,
      password: PASSWORD,
      ...(locationId ? { locationId } : {}),
    }),
    201,
  );
  return loginAs(ctx.app, email, PASSWORD);
}

describe('menu photos', () => {
  it('keeps a photo resized, without where it was taken, under a new id each time it changes', async () => {
    const phone = await picture(3000, 2000)
      .withExif({ IFD0: { Copyright: 'SECRET-PLACE' } })
      .jpeg()
      .toBuffer();
    expect(phone.toString('latin1')).toContain('SECRET-PLACE');
    const { photoId } = await ok(api('PUT', `/menu-items/${burger}/photo`, owner, b64(phone)));

    const full = await photoOf(photoId, owner, 'full');
    const thumb = await photoOf(photoId, owner);
    expect(full.headers['content-type']).toBe('image/webp');
    expect(full.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    expect(full.headers['x-content-type-options']).toBe('nosniff');
    expect(await sharp(full.rawPayload).metadata()).toMatchObject({
      format: 'webp',
      width: 1200,
      height: 800,
    });
    expect(await sharp(thumb.rawPayload).metadata()).toMatchObject({ width: 400, height: 300 });
    expect(thumb.rawPayload.length).toBeLessThan(40_000);
    for (const r of [full, thumb]) {
      expect((await sharp(r.rawPayload).metadata()).exif).toBeUndefined();
      expect(r.rawPayload.toString('latin1')).not.toContain('SECRET-PLACE');
    }

    // Both menus name it; a second photo replaces the first, which is gone.
    const next = await ok(
      api(
        'PUT',
        `/menu-items/${burger}/photo`,
        owner,
        b64(await picture(300, 900).png().toBuffer()),
      ),
    );
    expect(next.photoId).not.toBe(photoId);
    expect((await photoOf(photoId, owner)).statusCode).toBe(404);
    const hq = await ok(api('GET', `/businesses/${biz}/menu`, owner));
    expect(hq.items[0].photoId).toBe(next.photoId);
    const pos = (await ok(api('GET', `/locations/${loc}/menu`, owner))) as PosMenu;
    expect(pos.categories[0]!.items[0]!.photoId).toBe(next.photoId);
    // Other changes to the item leave it alone.
    const renamed = await ok(api('PATCH', `/menu-items/${burger}`, owner, { name: 'Big burger' }));
    expect(renamed.photoId).toBe(next.photoId);

    expect(await ok(api('DELETE', `/menu-items/${burger}/photo`, owner))).toEqual({
      photoId: null,
    });
    expect(await stored()).toBe(0);
  });

  it('turns a photo the way the phone was held', async () => {
    const sideways = await picture(900, 600).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const { photoId } = await ok(api('PUT', `/menu-items/${burger}/photo`, owner, b64(sideways)));
    const full = await photoOf(photoId, owner, 'full');
    expect(await sharp(full.rawPayload).metadata()).toMatchObject({ width: 600, height: 900 });
  });

  it('refuses what is not a picture, whatever it calls itself', async () => {
    const jpeg = await picture(800, 600).jpeg().toBuffer();
    const put = (body: unknown, token = owner) =>
      api('PUT', `/menu-items/${burger}/photo`, token, body);
    // A page, a drawing that can hold scripts, a program, and the first bytes of a JPEG with a page behind them.
    for (const fake of [
      Buffer.from('<!doctype html><script>alert(1)</script>'),
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
      Buffer.from('GIF89a' + '\0'.repeat(200)),
      Buffer.from('MZ\x90\0' + '\0'.repeat(200), 'latin1'),
      Buffer.concat([jpeg.subarray(0, 4), Buffer.from('<script>alert(1)</script>'.repeat(20))]),
      jpeg.subarray(0, 300), // cut off
    ])
      await fails(put(b64(fake)), 400, 'NOT_A_PHOTO');
    // Small on disk, enormous unpacked.
    const bomb = await picture(9000, 9000, '#ffffff').png({ compressionLevel: 9 }).toBuffer();
    expect(bomb.length).toBeLessThan(5 * 1024 * 1024);
    await fails(put(b64(bomb)), 400, 'PHOTO_TOO_LARGE');
    await fails(put(b64(Buffer.concat([jpeg, Buffer.alloc(5 * 1024 * 1024)]))), 400);
    await fails(put({ photo: 'not base64!' }), 400);
    expect(await stored()).toBe(0);
  });

  it('only whoever manages the whole menu changes it, and a photo is seen in its own business only', async () => {
    const body = b64(await picture(400, 300).webp().toBuffer());
    const { photoId } = await ok(api('PUT', `/menu-items/${burger}/photo`, owner, body));
    const staff = await member('staff', 'sam');
    const local = await member('manager', 'lou', loc);
    const other = await loginAs(ctx.app, ORG_B.ownerEmail);
    for (const token of [staff, local]) {
      await fails(api('PUT', `/menu-items/${burger}/photo`, token, body), 403);
      await fails(api('DELETE', `/menu-items/${burger}/photo`, token), 403);
      expect((await photoOf(photoId, token)).statusCode).toBe(200);
    }
    await fails(api('PUT', `/menu-items/${burger}/photo`, other, body), 404);
    expect((await photoOf(photoId, other)).statusCode).toBe(404);
    const asDevice = (deviceToken?: string) =>
      ctx.app.inject({
        url: `/api/v1/photos/${photoId}`,
        headers: deviceToken ? { 'x-device-token': deviceToken } : {},
      });
    expect((await asDevice(ORG_A.deviceToken)).statusCode).toBe(200);
    expect((await asDevice(ORG_B.deviceToken)).statusCode).toBe(404);
    expect((await asDevice('nonsense')).statusCode).toBe(401);
    expect((await asDevice()).statusCode).toBe(401);
  });

  it('the public menu shows the photos of what is on it, and no other', async () => {
    const put = async (id: string) =>
      (
        await ok(
          api(
            'PUT',
            `/menu-items/${id}/photo`,
            owner,
            b64(await picture(800, 600).jpeg().toBuffer()),
          ),
        )
      ).photoId as string;
    const photoId = await put(burger);
    await ok(
      api('PUT', `/locations/${loc}/storefront`, owner, {
        slug: 'alpha-photos',
        displayName: 'Alpha Bistro',
      }),
    );
    const pub = (path: string) => ctx.app.inject({ url: `/api/v1/public/storefronts/${path}` });
    const shown = async (id = photoId, slug = 'alpha-photos') =>
      (await pub(`${slug}/photos/${id}`)).statusCode;
    expect(await shown()).toBe(404); // not published yet
    await ok(
      api('PUT', `/locations/${loc}/storefront/hours`, owner, {
        weekly: [{ weekday: 1, opensMinute: 600, closesMinute: 1200 }],
        closedDays: [],
      }),
    );
    await ok(api('POST', `/locations/${loc}/storefront/publish`, owner, { published: true }));

    const res = await pub(`alpha-photos/photos/${photoId}?size=full`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=86400');
    expect(res.headers['content-type']).toBe('image/webp');
    const menu = (await pub('alpha-photos/menu')).json();
    expect(menu.categories[0].items[0].photoId).toBe(photoId);
    // The logo is on receipts, not on the public menu; a hidden item's photo is not on it either.
    const { logoPhotoId } = await ok(
      api(
        'PUT',
        `/locations/${loc}/receipt-logo`,
        owner,
        b64(await picture(200, 100).png().toBuffer()),
      ),
    );
    expect(await shown(logoPhotoId)).toBe(404);
    expect(await shown(photoId, 'no-such-place')).toBe(404);
    await ok(api('PATCH', `/menu-items/${burger}`, owner, { online: false }));
    expect(await shown()).toBe(404);
  });
});

describe('Settings > Receipts', () => {
  const settings = {
    footer: 'Grazie!\nSee you soon',
    showAddress: true,
    showTaxNumber: true,
    taxNumber: '12-3456789',
    addressLine1: '1 High St',
    city: 'New York',
    postcode: '10001',
  };
  const url = `/locations/${loc}/receipt-settings`;

  it('puts the address, tax number, footer and logo on the receipt, or leaves them off', async () => {
    const pin = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/pin-login',
      headers: { 'x-device-token': ORG_A.deviceToken },
      payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
    });
    const staff = pin.json().accessToken as string;
    const order = await ok(
      api('POST', '/orders', staff, { locationId: loc, type: 'takeaway', covers: 1 }),
      201,
    );
    const receipt = async () =>
      (await ok(api('GET', `/orders/${order.id}/receipt`, staff))) as Receipt;
    expect((await receipt()).footer ?? DEFAULT_RECEIPT_FOOTER).toBe(DEFAULT_RECEIPT_FOOTER);

    expect(await ok(api('PUT', url, owner, settings))).toMatchObject(settings);
    const logo = await ok(
      api(
        'PUT',
        `/locations/${loc}/receipt-logo`,
        owner,
        b64(await picture(2000, 1000).png().toBuffer()),
      ),
    );
    const full = await receipt();
    expect(full).toMatchObject({
      footer: settings.footer,
      taxNumber: settings.taxNumber,
      logoPhotoId: logo.logoPhotoId,
    });
    expect(full.address.join(' ')).toContain('1 High St');

    await ok(api('PUT', url, owner, { ...settings, showAddress: false, showTaxNumber: false }));
    expect(await receipt()).toMatchObject({ address: [], taxNumber: null });
    expect(
      (await ok(api('DELETE', `/locations/${loc}/receipt-logo`, owner))).logoPhotoId,
    ).toBeNull();
    expect((await receipt()).logoPhotoId ?? null).toBeNull();
    expect(await stored()).toBe(0);
  });

  it('is the owner’s to change: not staff, not a manager of one location, not another organisation', async () => {
    const staff = await member('staff', 'sam');
    const local = await member('manager', 'lou', loc);
    for (const token of [staff, local]) {
      await fails(api('GET', url, token), 403);
      await fails(api('PUT', url, token, settings), 403);
    }
    const other = await loginAs(ctx.app, ORG_B.ownerEmail);
    await fails(api('PUT', url, other, settings), 404);
    await fails(api('PUT', url, owner, { ...settings, footer: 'x'.repeat(301) }), 400);
  });

  it('makes a black and white logo for the printer, rows in whole bytes', async () => {
    // Ten dots wide: black, white, black, then white; the second row all black.
    const grey = Uint8Array.from([
      0,
      255,
      0,
      255,
      255,
      255,
      255,
      255,
      255,
      0,
      ...Array(10).fill(9),
    ]);
    expect([...toDots(grey, 10, 2)]).toEqual([0b10100000, 0b01000000, 0xff, 0b11000000]);

    // See-through logos print on white, not as a black block.
    const clear = await sharp({
      create: { width: 640, height: 320, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer();
    const { logoPhotoId } = await ok(
      api('PUT', `/locations/${loc}/receipt-logo`, owner, b64(clear)),
    );
    const [row] = await owners.db
      .select()
      .from(schema.photos)
      .where(eq(schema.photos.id, logoPhotoId));
    expect([row!.rasterWidth, row!.rasterHeight]).toEqual([320, 160]);
    expect(row!.raster!.length).toBe(40 * 160);
    expect(row!.raster!.every((b) => b === 0)).toBe(true);
  });
});
