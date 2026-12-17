import { hash, verify } from '@node-rs/argon2';
import { createHash, randomBytes } from 'node:crypto';

// argon2id with the library's OWASP-aligned defaults (19 MiB memory, 2 iterations).
export const hashSecret = (secret: string): Promise<string> => hash(secret);

export async function verifySecret(storedHash: string, secret: string): Promise<boolean> {
  try {
    return await verify(storedHash, secret);
  } catch {
    return false;
  }
}

let dummyHash: Promise<string> | undefined;
/** Spend the same time as a real check, so response timing doesn't reveal which emails exist. */
export async function burnVerifyTime(): Promise<void> {
  dummyHash ??= hash(randomBytes(16).toString('hex'));
  await verifySecret(await dummyHash, 'not-the-password');
}

/** High-entropy opaque token (refresh tokens, device tokens). */
export const randomToken = (): string => randomBytes(32).toString('base64url');

/** Opaque tokens are high-entropy, so a fast hash is enough to store them. */
export const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
