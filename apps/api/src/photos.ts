import { schema } from '@tably/db/pg';
import {
  PHOTO_FULL,
  PHOTO_THUMB,
  RECEIPT_MAX_BYTES,
  receiptTypeOf,
  type ReceiptLogo,
} from '@tably/domain';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import type { Tx } from './db';
import { AppError } from './errors';

/*
 * Pictures people upload. The file is only ever read: it is recognised by its bytes, decoded (which a page or a program
 * renamed .jpg does not survive) and drawn again as WebP or PNG, so nothing hidden in it is kept, handed to a tablet or
 * put on the public menu. That also leaves out where and when a phone took it.
 */

const { photos } = schema;

/** A phone's 48-megapixel photo passes; a small file that unpacks into gigabytes does not. */
const MAX_PIXELS = 50_000_000;
/** One at a time per picture: uploads are rare, and the API's other requests need the processor more. */
sharp.concurrency(1);
sharp.cache(false);

/** The logo on paper: a receipt printer puts down 8 dots a millimetre, so this is 40 mm wide (58 mm paper fits 48). */
const RASTER = { width: 320, height: 160 };

const notAPhoto = () =>
  new AppError(400, 'NOT_A_PHOTO', 'That file is not a JPEG, PNG or WebP picture we can read');

function read(base64: string) {
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length > RECEIPT_MAX_BYTES)
    throw new AppError(400, 'PHOTO_TOO_LARGE', 'The photo is larger than 5 MB');
  if (!receiptTypeOf(bytes)) throw notAPhoto();
  // `rotate()` turns it the way the phone was held.
  return () => sharp(bytes, { limitInputPixels: MAX_PIXELS, failOn: 'error' }).rotate();
}

async function drawn<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (/pixel limit/i.test((error as Error).message))
      throw new AppError(400, 'PHOTO_TOO_LARGE', 'The photo has too many pixels: make it smaller');
    throw notAPhoto();
  }
}

/** A menu photo: the large picture and a small one cut to the shape of an item card. */
export async function menuPhoto(base64: string) {
  const picture = read(base64);
  return drawn(async () => {
    const full = await picture()
      .resize({ ...PHOTO_FULL, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer({ resolveWithObject: true });
    const thumb = await picture()
      .resize({ ...PHOTO_THUMB, fit: 'cover' })
      .webp({ quality: 72 })
      .toBuffer();
    return {
      kind: 'menu' as const,
      contentType: 'image/webp',
      width: full.info.width,
      height: full.info.height,
      full: full.data,
      thumb,
    };
  });
}

/** The receipt logo: for screens as it is, and in black and white dots for the printer. */
export async function receiptLogo(base64: string) {
  const picture = read(base64);
  return drawn(async () => {
    const full = await picture()
      .resize({ width: 640, height: 320, fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer({ resolveWithObject: true });
    const { data, info } = await picture()
      .flatten({ background: '#ffffff' })
      .resize({ ...RASTER, fit: 'inside', withoutEnlargement: true })
      .greyscale()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return {
      kind: 'logo' as const,
      contentType: 'image/png',
      width: full.info.width,
      height: full.info.height,
      full: full.data,
      raster: toDots(data, info.width, info.height, info.channels),
      rasterWidth: info.width,
      rasterHeight: info.height,
    };
  });
}

/** Grey to black dots: each row in whole bytes, the leftmost dot the highest bit (what GS v 0 takes). */
export function toDots(grey: Uint8Array, width: number, height: number, channels = 1): Buffer {
  const rowBytes = Math.ceil(width / 8);
  const out = Buffer.alloc(rowBytes * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (grey[(y * width + x) * channels]! < 128) out[y * rowBytes + (x >> 3)]! |= 0x80 >> (x & 7);
  return out;
}

export async function savePhoto(
  tx: Tx,
  at: { orgId: string; businessId: string },
  photo: Awaited<ReturnType<typeof menuPhoto>> | Awaited<ReturnType<typeof receiptLogo>>,
): Promise<string> {
  const [row] = await tx
    .insert(photos)
    .values({ orgId: at.orgId, businessId: at.businessId, ...photo })
    .returning({ id: photos.id });
  return row!.id;
}

/** Once nothing points at it any more. */
export async function dropPhoto(tx: Tx, id: string | null): Promise<void> {
  if (id) await tx.delete(photos).where(eq(photos.id, id));
}

/** The business's logo for a Relay's printers. */
export async function logoRaster(tx: Tx, id: string | null): Promise<ReceiptLogo | null> {
  if (!id) return null;
  const [p] = await tx
    .select({ data: photos.raster, width: photos.rasterWidth, height: photos.rasterHeight })
    .from(photos)
    .where(eq(photos.id, id));
  if (!p?.data || !p.width || !p.height) return null;
  return { width: p.width, height: p.height, data: p.data.toString('base64') };
}
