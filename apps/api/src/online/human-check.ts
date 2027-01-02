/*
 * "Is this checkout a person?" (phase 7 slice 9): a check the storefront's guest passes before an online order is
 * placed. Behind an interface, like the payment processor, so Turnstile is one adapter among possible others:
 *   - `turnstile`: Cloudflare Turnstile. The storefront shows the widget with the site key and sends its token; the
 *     API asks Cloudflare's siteverify with the secret key. Tokens are single-use and short-lived.
 *   - `fake`: for development and tests; passes `FAKE_HUMAN_TOKEN`, fails anything else. Never in production.
 * In production, the fake or Turnstile without its secret is refused: online checkout is unavailable (the storefront
 * says so) rather than open to bots.
 */
import { FAKE_HUMAN_TOKEN } from '@tably/domain';
import type { Config } from '../config';

export type HumanCheckResult = 'passed' | 'failed' | 'unavailable';

export interface HumanCheck {
  readonly kind: 'turnstile' | 'fake';
  /** `unavailable`: the checker could not be asked (network, outage); the guest may try again. */
  verify(token: string | undefined, remoteIp: string): Promise<HumanCheckResult>;
}

export const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const VERIFY_TIMEOUT_MS = 5_000;

export class TurnstileCheck implements HumanCheck {
  readonly kind = 'turnstile';
  constructor(
    private readonly secret: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async verify(token: string | undefined, remoteIp: string): Promise<HumanCheckResult> {
    if (!token) return 'failed';
    const form = new URLSearchParams({ secret: this.secret, response: token, remoteip: remoteIp });
    try {
      const res = await this.fetchFn(SITEVERIFY_URL, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
      });
      if (!res.ok) return 'unavailable';
      const body = (await res.json()) as { success?: unknown; 'error-codes'?: unknown };
      if (body.success === true) return 'passed';
      // Cloudflare's own trouble (an `internal-error`) is not the guest's fault.
      const codes = Array.isArray(body['error-codes']) ? body['error-codes'] : [];
      return codes.includes('internal-error') ? 'unavailable' : 'failed';
    } catch {
      return 'unavailable';
    }
  }
}

export class FakeHumanCheck implements HumanCheck {
  readonly kind = 'fake';
  verify(token: string | undefined): Promise<HumanCheckResult> {
    return Promise.resolve(token === FAKE_HUMAN_TOKEN ? 'passed' : 'failed');
  }
}

/**
 * The check this API runs, or why online checkout is refused: in production the fake, or Turnstile without its secret
 * key. Development and tests use the fake unless told otherwise.
 */
export function createHumanCheck(
  config: Pick<Config, 'NODE_ENV' | 'HUMAN_CHECK' | 'TURNSTILE_SECRET_KEY'>,
  fetchFn: typeof fetch = fetch,
): { check: HumanCheck | null; refusal: string | null } {
  const production = config.NODE_ENV === 'production';
  const kind = config.HUMAN_CHECK ?? (production ? 'turnstile' : 'fake');
  if (kind === 'fake')
    return production
      ? { check: null, refusal: 'HUMAN_CHECK=fake is not allowed in production' }
      : { check: new FakeHumanCheck(), refusal: null };
  if (!config.TURNSTILE_SECRET_KEY)
    return { check: null, refusal: 'TURNSTILE_SECRET_KEY is not set' };
  return { check: new TurnstileCheck(config.TURNSTILE_SECRET_KEY, fetchFn), refusal: null };
}
