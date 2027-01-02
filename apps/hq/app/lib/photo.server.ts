import { RECEIPT_MAX_BYTES } from '@tably/domain';

export const PHOTO_TOO_LARGE = 'The photo is larger than 5 MB';

/** The photo a form sent, base64; undefined when it has none, null when it is too large. */
export async function photoOf(form: FormData): Promise<string | null | undefined> {
  const file = form.get('photo');
  if (!(file instanceof File) || file.size === 0) return undefined;
  if (file.size > RECEIPT_MAX_BYTES) return null;
  return Buffer.from(await file.arrayBuffer()).toString('base64');
}
