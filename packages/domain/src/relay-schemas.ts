import { z } from 'zod';
import { uuidSchema } from './schemas';

/*
 * Relay pairing (design hq-relay-pairing): the Relay shows a 6-character code, an admin types it into HQ,
 * and the Relay collects its credential by polling. Requests from a paired Relay carry its credential and
 * an ed25519 signature made with the key it generated before pairing.
 */

/** Code characters: no 0/O or 1/I, so the code can be read off a screen or label. */
export const RELAY_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const RELAY_CODE_LENGTH = 6;
export const RELAY_CODE_TTL_MINUTES = 10;

/** Upper-cases and strips spaces/dashes, then checks the characters. */
export const relayCodeSchema = z
  .string()
  .transform((s) => s.replace(/[\s-]/g, '').toUpperCase())
  .pipe(
    z
      .string()
      .length(RELAY_CODE_LENGTH, 'The code has 6 characters')
      .regex(new RegExp(`^[${RELAY_CODE_ALPHABET}]+$`), 'That is not a Relay code'),
  );

/** What the Relay measured about its network, shown in HQ's network check. */
export const relayNetworkSchema = z.object({
  lanAddresses: z.array(z.string().max(64)).max(8),
  /** Round trip to the cloud API when the Relay asked for its code. */
  latencyMs: z.number().int().min(0).max(60_000).nullable(),
});
export type RelayNetwork = z.infer<typeof relayNetworkSchema>;

export const createRelayPairingSchema = z.object({
  /** ed25519 public key, SPKI DER, base64. */
  publicKey: z.string().min(40).max(200),
  version: z.string().max(40),
  network: relayNetworkSchema,
});
export type CreateRelayPairing = z.infer<typeof createRelayPairingSchema>;

export const relayPairingCreatedSchema = z.object({
  requestId: uuidSchema,
  code: z.string(),
  /** Only the Relay knows this: it proves the poll comes from the box that asked for the code. */
  pollSecret: z.string(),
  expiresAt: z.string(),
});
export type RelayPairingCreated = z.infer<typeof relayPairingCreatedSchema>;

export const pollRelayPairingSchema = z.object({ pollSecret: z.string().min(20).max(200) });

export const relayIdentitySchema = z.object({
  deviceId: uuidSchema,
  name: z.string(),
  orgId: uuidSchema,
  businessId: uuidSchema,
  businessName: z.string(),
  locationId: uuidSchema,
  locationName: z.string(),
});
export type RelayIdentity = z.infer<typeof relayIdentitySchema>;

export const relayPairingPollSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('pending'), expiresAt: z.string() }),
  z.object({ status: z.literal('expired') }),
  /** Given once: the credential is not stored in plain text anywhere. */
  z.object({ status: z.literal('paired'), credential: z.string(), relay: relayIdentitySchema }),
]);
export type RelayPairingPoll = z.infer<typeof relayPairingPollSchema>;

export const claimRelaySchema = z.object({
  code: relayCodeSchema,
  name: z.string().trim().min(1).max(80).default('Relay'),
  /** Replace the location's current Relay (it is revoked). */
  replace: z.boolean().default(false),
});

export const claimedRelaySchema = z.object({
  device: z.object({ id: uuidSchema, name: z.string(), locationId: uuidSchema }),
  version: z.string(),
  network: relayNetworkSchema,
});
export type ClaimedRelay = z.infer<typeof claimedRelaySchema>;

// ─── signed requests ─────────────────────────────────────────────────────────

export const RELAY_TIMESTAMP_HEADER = 'x-relay-timestamp';
export const RELAY_SIGNATURE_HEADER = 'x-relay-signature';
/** How far the Relay clock may be from the cloud's before a signed request is refused. */
export const RELAY_SIGNATURE_WINDOW_MS = 5 * 60_000;

/**
 * The text a Relay signs: method, path with query, timestamp (ms) and the SHA-256 (hex) of the exact JSON
 * body it sends ('' for none). Both sides build it with this function.
 */
export function relaySignedText(
  method: string,
  path: string,
  timestamp: string,
  bodySha256Hex: string,
): string {
  return `${method.toUpperCase()}\n${path}\n${timestamp}\n${bodySha256Hex}`;
}

// ─── the Relay's own status (what its console shows) ─────────────────────────

export const relayPairingStateSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('unpaired'), code: z.string(), expiresAt: z.string() }),
  /** No code yet: the cloud could not be reached. */
  z.object({ status: z.literal('waiting'), error: z.string() }),
  z.object({ status: z.literal('paired'), identity: relayIdentitySchema }),
]);
export type RelayPairingState = z.infer<typeof relayPairingStateSchema>;

export const relayStatusSchema = z.object({
  service: z.literal('tably-relay'),
  version: z.string(),
  uptimeSeconds: z.number().int(),
  port: z.number().int(),
  lanAddresses: z.array(z.string()),
  pairing: relayPairingStateSchema,
  sync: z.object({
    cloud: z.enum(['unknown', 'ok', 'down']),
    lastAttemptAt: z.string().nullable(),
    lastSuccessAt: z.string().nullable(),
    lastError: z.string().nullable(),
    consecutiveFailures: z.number().int(),
    pending: z.number().int(),
  }),
});
export type RelayStatus = z.infer<typeof relayStatusSchema>;
