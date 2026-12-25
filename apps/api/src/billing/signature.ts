import { createHmac, timingSafeEqual } from 'node:crypto';
import { WEBHOOK_TOLERANCE_SECONDS, WebhookSignatureError } from './processor';

/**
 * Signed webhooks: `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`. A common scheme (Stripe uses it); the
 * fake processor signs its own webhooks the same way, so the webhook route is tested the way it runs.
 */
export function signPayload(secret: string, body: string, at = new Date()): string {
  const t = Math.floor(at.getTime() / 1000);
  const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  return `t=${t},v1=${v1}`;
}

export function verifySignedPayload(
  header: string | string[] | undefined,
  secret: string,
  body: string,
  now = new Date(),
): void {
  if (typeof header !== 'string' || header.length === 0)
    throw new WebhookSignatureError('The webhook is not signed');
  const parts = header.split(',').map((p) => p.trim().split('=') as [string, string]);
  const t = Number(parts.find(([k]) => k === 't')?.[1]);
  const signatures = parts.filter(([k]) => k === 'v1').map(([, v]) => v);
  if (!Number.isFinite(t) || signatures.length === 0)
    throw new WebhookSignatureError('The webhook signature is malformed');
  if (Math.abs(now.getTime() / 1000 - t) > WEBHOOK_TOLERANCE_SECONDS)
    throw new WebhookSignatureError('The webhook is too old or from the future');
  const expected = createHmac('sha256', secret).update(`${t}.${body}`).digest();
  const matches = signatures.some((s) => {
    const given = Buffer.from(s, 'hex');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
  if (!matches) throw new WebhookSignatureError('The webhook signature does not match');
}
