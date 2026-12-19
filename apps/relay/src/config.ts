import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const here = path.dirname(fileURLToPath(import.meta.url));
// src/ in dev and dist/ in production are both one level below apps/relay.
const appsDir = path.resolve(here, '../..');

const envSchema = z.object({
  RELAY_HOST: z.string().default('0.0.0.0'),
  RELAY_PORT: z.coerce.number().int().positive().default(4100),
  RELAY_API_URL: z.url().default('http://localhost:4000'),
  RELAY_DB_PATH: z.string().default('./data/relay.sqlite'),
  RELAY_SYNC_INTERVAL_MS: z.coerce.number().int().min(1000).default(15_000),
  RELAY_TERMINAL_DIST: z.string().default(path.join(appsDir, 'terminal/dist')),
  RELAY_KDS_DIST: z.string().default(path.join(appsDir, 'kds/dist')),
  RELAY_CONSOLE_DIST: z.string().default(path.join(appsDir, 'relay-console/dist')),
  /** The address tablets should use, when the Relay picks the wrong network card. */
  RELAY_LAN_ADDRESS: z.string().optional(),
  /** How often an unpaired Relay asks whether its code was entered in HQ. */
  RELAY_PAIRING_POLL_MS: z.coerce.number().int().min(200).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

export type RelayConfig = z.infer<typeof envSchema>;

export function loadRelayConfig(env: NodeJS.ProcessEnv = process.env): RelayConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(
      `Invalid relay environment:\n${parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n')}`,
    );
  }
  return parsed.data;
}
