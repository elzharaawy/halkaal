import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const here = path.dirname(fileURLToPath(import.meta.url));
// src/ in dev and dist/ in a build are both one level below apps/relay.
const appsDir = path.resolve(here, '../..');
// A release (package.mjs, the Windows setup, an update) puts relay/main.js next to apps/terminal, apps/kds and
// apps/console.
const releaseApps = path.resolve(here, '../apps');
const appDist = (release: string, dev: string) =>
  existsSync(path.join(releaseApps, release))
    ? path.join(releaseApps, release)
    : path.join(appsDir, dev);

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  /**
   * HTTPS on the venue network (plan §12): on by default in production, where plain HTTP is refused; off by
   * default in development.
   */
  RELAY_HTTPS: z.enum(['on', 'off']).optional(),
  /** With HTTPS on, the console is also served over plain HTTP on this port, on 127.0.0.1 only. */
  RELAY_CONSOLE_PORT: z.coerce.number().int().positive().default(4101),
  RELAY_HOST: z.string().default('0.0.0.0'),
  RELAY_PORT: z.coerce.number().int().positive().default(4100),
  RELAY_API_URL: z.url().default('http://127.0.0.1:4000'),
  /**
   * Only for a private copy of Tably behind Cloudflare Access (docs/staging-steps.md): the service token that lets this
   * Relay's calls through its sign-in page. Both or neither; never logged.
   */
  RELAY_ACCESS_CLIENT_ID: z.string().trim().min(1).optional(),
  RELAY_ACCESS_CLIENT_SECRET: z.string().trim().min(1).optional(),
  RELAY_DB_PATH: z.string().default('./data/relay.sqlite'),
  RELAY_SYNC_INTERVAL_MS: z.coerce.number().int().min(1000).default(15_000),
  RELAY_TERMINAL_DIST: z.string().default(appDist('terminal', 'terminal/dist')),
  RELAY_KDS_DIST: z.string().default(appDist('kds', 'kds/dist')),
  RELAY_CONSOLE_DIST: z.string().default(appDist('console', 'relay-console/dist')),
  /** The address tablets should use, when the Relay picks the wrong network card. */
  RELAY_LAN_ADDRESS: z.string().optional(),
  /**
   * Automatic updates (updates.ts): the folder for downloaded versions and the update state. The Windows service
   * wrapper sets it (<data>/updates); unset, as in development, there are no automatic updates.
   */
  RELAY_UPDATE_DIR: z.string().optional(),
  /** How often to ask the cloud for a new version. */
  RELAY_UPDATE_CHECK_MS: z.coerce
    .number()
    .int()
    .min(60_000)
    .default(6 * 3_600_000),
  /** How often an unpaired Relay asks whether its code was entered in HQ. */
  RELAY_PAIRING_POLL_MS: z.coerce.number().int().min(200).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

/** Cloudflare Access's service token headers, or none. */
export function accessHeaders(
  config: Pick<RelayConfig, 'RELAY_ACCESS_CLIENT_ID' | 'RELAY_ACCESS_CLIENT_SECRET'>,
): Record<string, string> {
  const { RELAY_ACCESS_CLIENT_ID: id, RELAY_ACCESS_CLIENT_SECRET: secret } = config;
  return id && secret ? { 'cf-access-client-id': id, 'cf-access-client-secret': secret } : {};
}

export type RelayConfig = z.infer<typeof envSchema> & { https: boolean };

export function loadRelayConfig(env: NodeJS.ProcessEnv = process.env): RelayConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(
      `Invalid relay environment:\n${parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n')}`,
    );
  }
  const { NODE_ENV, RELAY_HTTPS } = parsed.data;
  const https = (RELAY_HTTPS ?? (NODE_ENV === 'production' ? 'on' : 'off')) === 'on';
  if (NODE_ENV === 'production' && !https)
    throw new Error(
      'Invalid relay environment:\n  RELAY_HTTPS: plain HTTP on the venue network is for development only',
    );
  const { RELAY_ACCESS_CLIENT_ID: id, RELAY_ACCESS_CLIENT_SECRET: secret } = parsed.data;
  if (Boolean(id) !== Boolean(secret))
    throw new Error(
      'Invalid relay environment:\n  RELAY_ACCESS_CLIENT_ID and RELAY_ACCESS_CLIENT_SECRET go together',
    );
  if (id && new URL(parsed.data.RELAY_API_URL).protocol !== 'https:')
    throw new Error(
      'Invalid relay environment:\n  RELAY_API_URL: must be https when an Access service token is sent',
    );
  return { ...parsed.data, https };
}
