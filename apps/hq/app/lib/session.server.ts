import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { createCookie } from 'react-router';
import { sessionSecret } from './env.server';

/** What HQ remembers about a signed-in user. It lives only in an encrypted, httpOnly cookie. */
export interface AuthState {
  accessToken: string;
  refreshToken: string;
  /** epoch ms when the access token expires */
  expiresAt: number;
  orgId: string;
  organisations: { orgId: string; orgName: string; role: string }[];
}

const secure = process.env.NODE_ENV === 'production';
const authCookie = createCookie('tably_session', {
  httpOnly: true,
  sameSite: 'lax',
  secure,
  path: '/',
  maxAge: 60 * 60 * 24 * 30,
});

/** The location the user last picked in the switcher. Not sensitive. */
export const locationCookie = createCookie('tably_location', {
  sameSite: 'lax',
  secure,
  path: '/',
  maxAge: 60 * 60 * 24 * 365,
});

const key = () => createHash('sha256').update(sessionSecret()).digest();

function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

function decrypt(value: string): string {
  const raw = Buffer.from(value, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', key(), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
}

export async function readAuth(request: Request): Promise<AuthState | null> {
  const value: unknown = await authCookie.parse(request.headers.get('Cookie'));
  if (typeof value !== 'string' || !value) return null;
  try {
    return JSON.parse(decrypt(value)) as AuthState;
  } catch {
    return null; // tampered, or encrypted with an old secret
  }
}

export const writeAuth = (state: AuthState): Promise<string> =>
  authCookie.serialize(encrypt(JSON.stringify(state)));
export const clearAuth = (): Promise<string> => authCookie.serialize('', { maxAge: 0 });

export async function readLocationId(request: Request): Promise<string | null> {
  const value: unknown = await locationCookie.parse(request.headers.get('Cookie'));
  return typeof value === 'string' && value ? value : null;
}
