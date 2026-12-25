import { z } from 'zod';

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_HOST: z.string().default('0.0.0.0'),
  API_PORT: z.coerce.number().int().positive().default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  /**
   * Keys for online orders' status links (phase 7 slice 9), newest first, separated by commas: new links are made with
   * the first; the others only let a repeated checkout find the link it was given. A link is found by its hash, so links
   * already given keep working whatever the keys. Rotate by putting a new key first (runbook); never JWT_SECRET.
   */
  STATUS_LINK_KEYS: z
    .string()
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    )
    .pipe(
      z
        .array(z.string().min(32, 'each STATUS_LINK_KEYS key must be at least 32 characters'))
        .min(1, 'STATUS_LINK_KEYS needs at least one key'),
    ),
  CORS_ORIGINS: z
    .string()
    .default('http://localhost:5173')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  QUEUES_ENABLED: bool.default(true),
  RATE_LIMIT_ENABLED: bool.default(true),
  /**
   * Proxies whose `X-Forwarded-For` is believed (Fastify `trustProxy`): `true`, a number of hops, or addresses / CIDRs
   * separated by commas. In production name the load balancer and the storefront's servers, so public rate limits count
   * each guest, not the storefront. Unset: no proxy is trusted.
   */
  TRUST_PROXY: z
    .string()
    .optional()
    .transform((v) => {
      if (!v || v === 'false') return false;
      if (v === 'true') return true;
      if (/^\d+$/.test(v)) return Number(v);
      return v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }),
  /** Relays serve tablets at `<a-b-c-d>.r<device id>.<RELAY_DOMAIN>` (plan §12). */
  RELAY_DOMAIN: z.string().default('venue.tably.test'),
  /** The CA that signs Relay certificates (PEM; a literal `\n` may stand for line breaks). Unset: no certificates. */
  RELAY_CA_CERT: z.string().optional(),
  RELAY_CA_KEY: z.string().optional(),
  /**
   * Relay software updates: a folder of signed releases (`tably-relay-<version>.json` + `.bundle`, made by
   * `pnpm --filter @tably/relay release`). Unset: Relays are told there is no update.
   */
  RELAY_UPDATES_DIR: z.string().optional(),
  /** Scheduled reports are e-mailed through Resend. Without a key nothing is sent: the mail is only logged. */
  RESEND_API_KEY: z.string().min(1).optional(),
  /** The sender, on a domain verified at Resend: `Tably <reports@example.com>`. Required with a key. */
  MAIL_FROM: z.string().min(1).optional(),
  /** Where HQ is reached, for the links in e-mails and the processor's return pages. */
  HQ_URL: z.string().url().default('http://localhost:5173'),
  /** The guest storefront's address (slice 9): links in guests' e-mails to their order's status page. */
  STOREFRONT_URL: z.string().url().default('http://localhost:5174'),
  /** Where browsers reach this API (the fake processor's pages). Default http://localhost:<API_PORT>. */
  API_PUBLIC_URL: z.string().url().optional(),
  /**
   * Who bills Tably's subscriptions (phase 7 §14.2): `none` (plan §0: no processor, plans are kept by hand with
   * `subscription:manual`; the default in production), `fake` (the default in development and tests; refused in
   * production) or `stripe` (test mode only, switched off for now). Keys come from the environment, never from code or git.
   */
  PAYMENT_PROCESSOR: z.enum(['none', 'fake', 'stripe']).optional(),
  /** With no processor, HQ tells owners how to reach Tably to pay (e-mail, phone or a link). */
  BILLING_CONTACT: z.string().trim().min(1).max(200).optional(),
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  STRIPE_PUBLISHABLE_KEY: z.string().optional(),
  /**
   * The check a guest passes before an online order (phase 7 slice 9, `online/human-check.ts`): `turnstile` (the default in
   * production; needs TURNSTILE_SECRET_KEY) or `fake` (the default elsewhere; refused in production). In production a
   * missing key or the fake makes online checkout unavailable.
   */
  HUMAN_CHECK: z.enum(['turnstile', 'fake']).optional(),
  TURNSTILE_SECRET_KEY: z.string().min(1).optional(),
  /** The fake processor signs its webhooks with this. */
  FAKE_PROCESSOR_SECRET: z.string().min(16).default('fake-processor-webhook-secret'),
});

export type Config = Omit<z.infer<typeof envSchema>, 'PAYMENT_PROCESSOR'> & {
  PAYMENT_PROCESSOR: 'none' | 'fake' | 'stripe';
  accessTokenTtlSeconds: number;
  staffTokenTtlSeconds: number;
  refreshTokenTtlDays: number;
  maxPinAttempts: number;
  pinLockMinutes: number;
};

/**
 * Pieces of the secrets written in git (`.env.example`, dev, test, CI and e2e settings). Anyone can read them, so
 * production refuses a JWT_SECRET or status link key that contains one: a deployment that copied `.env.example`
 * would otherwise sign sign-ins anyone could forge (review of slice 9).
 */
export const PUBLIC_SECRET_MARKERS = [
  'change-me',
  'dev-only',
  'test-secret',
  'test-status-link-key',
  'ci-only',
  'load-only',
  'e2e-',
];
const isPublicSecret = (value: string) =>
  PUBLIC_SECRET_MARKERS.some((m) => value.toLowerCase().includes(m));

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid API environment:\n${issues}`);
  }
  if (parsed.data.STATUS_LINK_KEYS.includes(parsed.data.JWT_SECRET))
    throw new Error(
      'Invalid API environment:\n  STATUS_LINK_KEYS: must not contain JWT_SECRET (each is rotated on its own)',
    );
  if (new Set(parsed.data.STATUS_LINK_KEYS).size !== parsed.data.STATUS_LINK_KEYS.length)
    throw new Error('Invalid API environment:\n  STATUS_LINK_KEYS: a key is listed twice');
  if (
    parsed.data.NODE_ENV === 'production' &&
    [parsed.data.JWT_SECRET, ...parsed.data.STATUS_LINK_KEYS].some(isPublicSecret)
  )
    throw new Error(
      'Invalid API environment:\n  JWT_SECRET / STATUS_LINK_KEYS: a value from git (.env.example, dev or test) in production: make new ones (docs/runbooks/key-rotation.md)',
    );
  if (parsed.data.RESEND_API_KEY && !parsed.data.MAIL_FROM)
    throw new Error('Invalid API environment:\n  MAIL_FROM: required when RESEND_API_KEY is set');
  return {
    ...parsed.data,
    PAYMENT_PROCESSOR:
      parsed.data.PAYMENT_PROCESSOR ?? (parsed.data.NODE_ENV === 'production' ? 'none' : 'fake'),
    accessTokenTtlSeconds: 15 * 60,
    staffTokenTtlSeconds: 30 * 60,
    refreshTokenTtlDays: 30,
    maxPinAttempts: 5,
    pinLockMinutes: 15,
  };
}
