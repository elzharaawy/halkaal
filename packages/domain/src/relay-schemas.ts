import { z } from 'zod';
import { relayCustomersSchema } from './customers';
import { hqCloseCommandSchema, hqCloseResultSchema } from './hq-close';
import { hqKitchenCommandSchema, hqKitchenResultSchema } from './hq-kitchen';
import { posMenuSchema } from './menu-schemas';
import { myShiftSchema } from './labour';
import { onlineOrderSchema } from './online-orders';
import { orderMoveSchema } from './order-moves';
import { diningTableSchema, floorRoomSchema } from './order-schemas';
import { receiptLogoSchema, receiptSettingsSchema } from './photos';
import { pinSchema, uuidSchema } from './schemas';
import { keptRateSchema, printRateSchema } from './second-currency';
import { drawerExpenseCategorySchema } from './shifts';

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

/**
 * What replacing a location's Relay leaves on the old box (plan §8.5): the changes it said were still queued at
 * its last sync, and the cash drawer it has open, as far as the cloud knows. Its queued changes from before the
 * replacement still count when it next reaches the cloud.
 */
export const relayLeftBehindSchema = z.object({
  deviceId: uuidSchema,
  name: z.string(),
  lastSeenAt: z.string().nullable(),
  lastSyncAt: z.string().nullable(),
  queuedEvents: z.number().int(),
  queuedSince: z.string().nullable(),
  openShift: z
    .object({
      id: uuidSchema,
      openedAt: z.string(),
      openedByName: z.string(),
      openingFloatMinor: z.number().int(),
    })
    .nullable(),
});
export type RelayLeftBehind = z.infer<typeof relayLeftBehindSchema>;

export const claimedRelaySchema = z.object({
  device: z.object({ id: uuidSchema, name: z.string(), locationId: uuidSchema }),
  version: z.string(),
  network: relayNetworkSchema,
  /** The Relay this one replaced, and what it left behind. */
  replaced: relayLeftBehindSchema.nullable(),
});
export type ClaimedRelay = z.infer<typeof claimedRelaySchema>;

// ─── signed requests ─────────────────────────────────────────────────────────

export const RELAY_TIMESTAMP_HEADER = 'x-relay-timestamp';
export const RELAY_SIGNATURE_HEADER = 'x-relay-signature';
/** The Relay console warns when its clock is further than this from the cloud's (plan §8.7). */
export const RELAY_CLOCK_WARN_MS = 2 * 60_000;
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

/** Plan §12: once paired, the Relay console needs a manager's PIN (someone with `devices:manage`). */
export const RELAY_CONSOLE_PERMISSION = 'devices:manage';
export const relayConsoleSessionSchema = z.object({
  /** Paired with HQ data: the console asks for a manager's PIN. */
  required: z.boolean(),
  signedIn: z.object({ membershipId: uuidSchema, name: z.string() }).nullable(),
});
export type RelayConsoleSession = z.infer<typeof relayConsoleSessionSchema>;
export const relayConsoleSignInSchema = z.object({ membershipId: uuidSchema, pin: pinSchema });

export const relayStatusSchema = z.object({
  service: z.literal('tably-relay'),
  version: z.string(),
  uptimeSeconds: z.number().int(),
  port: z.number().int(),
  lanAddresses: z.array(z.string()),
  /** Where tablets reach the Relay (its certificate's hostname over HTTPS once it has one). */
  baseUrl: z.string(),
  /** HTTPS on the venue network: on in production; the certificate the Relay holds, if any. */
  https: z.object({
    on: z.boolean(),
    name: z.string().nullable(),
    notAfter: z.string().nullable(),
  }),
  pairing: relayPairingStateSchema,
  console: relayConsoleSessionSchema,
  /** The HQ data the Relay holds (null before the first download). */
  hqData: z
    .object({
      version: z.string(),
      receivedAt: z.string(),
      items: z.number().int(),
      staff: z.number().int(),
      tables: z.number().int(),
    })
    .nullable(),
  sync: z.object({
    cloud: z.enum(['unknown', 'ok', 'down']),
    lastAttemptAt: z.string().nullable(),
    lastSuccessAt: z.string().nullable(),
    lastError: z.string().nullable(),
    consecutiveFailures: z.number().int(),
    /** Events waiting for the cloud: how many, the oldest one's time, their size in bytes. */
    pending: z.number().int(),
    oldestPendingAt: z.string().nullable(),
    pendingBytes: z.number().int(),
    lastSyncedSeq: z.number().int(),
    lastUploadAt: z.string().nullable(),
    /** Events the cloud set aside (quarantine) and HQ has not replayed yet. */
    held: z.number().int(),
    offlineSince: z.string().nullable(),
    nextAttemptInMs: z.number().int(),
    /** Cloud clock minus the Relay clock (ms), as last measured; positive: the Relay is behind. */
    clockOffsetMs: z.number().int().nullable(),
  }),
});
export type RelayStatus = z.infer<typeof relayStatusSchema>;

// --- printing: network ESC/POS printers on the venue LAN ----------------------

/** A printer's station list holds this for tickets of items that have no kitchen station. */
export const NO_STATION = 'none';

/** 80 mm paper prints 48 characters a line (font A), 58 mm 32. */
export const PRINTER_COLUMNS = [48, 32] as const;

const PRIVATE_IPV4 =
  /^(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|169\.254\.\d{1,3}\.\d{1,3}|127\.\d{1,3}\.\d{1,3}\.\d{1,3})$/;
const LAN_NAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.local)?$/i;

/** A printer's address: an IPv4 address on the local network, or a LAN name (`kitchen-printer`, `epson.local`). */
export const printerHostSchema = z
  .string()
  .trim()
  .refine(
    (h) =>
      (PRIVATE_IPV4.test(h) && h.split('.').every((n) => Number(n) <= 255)) ||
      (!/^[\d.]+$/.test(h) && LAN_NAME.test(h)),
    "Use the printer's address on this network (like 192.168.1.50) or its local name",
  );

export const relayPrinterInputSchema = z.object({
  name: z.string().trim().min(1).max(60),
  host: printerHostSchema,
  port: z.number().int().min(1).max(65_535).default(9100),
  columns: z.union([z.literal(48), z.literal(32)]).default(48),
  /** Prints bills from the terminals' Print button. */
  receipts: z.boolean().default(false),
  /** Kitchen stations whose tickets it prints (`NO_STATION` for items without one). */
  stationIds: z.array(z.string().max(64)).max(50).default([]),
});
export type RelayPrinterInput = z.input<typeof relayPrinterInputSchema>;
export const relayPrinterPatchSchema = relayPrinterInputSchema.partial();

export const PRINTER_STATES = ['ready', 'paper_low', 'paper_out', 'offline', 'unknown'] as const;
export type PrinterState = (typeof PRINTER_STATES)[number];

export const relayPrinterSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  host: z.string(),
  port: z.number().int(),
  columns: z.number().int(),
  receipts: z.boolean(),
  stationIds: z.array(z.string()),
  /** ready, paper_low ("Paper low"), paper_out, offline (not answering), unknown (not checked yet). */
  state: z.enum(PRINTER_STATES),
  detail: z.string(),
  checkedAt: z.string().nullable(),
  /** Jobs waiting to print, and jobs given up on after 15 minutes (the console can send them again). */
  waiting: z.number().int(),
  failed: z.number().int(),
  lastPrintedAt: z.string().nullable(),
});
export type RelayPrinter = z.infer<typeof relayPrinterSchema>;

/** What a printer is set up as, all of it (the form's defaults filled in). */
export type RelayPrinterSettings = z.output<typeof relayPrinterInputSchema>;

/** HQ > Devices > Printers: what HQ asks a Relay to do. The Relay keeps the printers and does each once. */
export const PRINTER_COMMAND_KINDS = ['save', 'remove', 'test'] as const;
export const PRINTER_COMMAND_STATUSES = ['waiting', 'done', 'failed', 'expired'] as const;
export const printerCommandSchema = z.object({
  id: uuidSchema,
  kind: z.enum(PRINTER_COMMAND_KINDS),
  printerId: uuidSchema,
  /** `save`: the printer as it should be. */
  printer: relayPrinterInputSchema.nullable(),
});
export type PrinterCommand = z.output<typeof printerCommandSchema>;
export const printerCommandResultSchema = z.object({
  id: uuidSchema,
  /** A test print is done when the printer took it, not when it was asked for. */
  status: z.enum(['done', 'failed']),
  detail: z.string().max(300).nullable(),
});
export type PrinterCommandResult = z.infer<typeof printerCommandResultSchema>;
/** A test page nobody waits for any more is not printed: the Relay was out of reach for this long. */
export const TEST_PRINT_VALID_MS = 10 * 60_000;

/** HQ's printers, by location. */
export const hqPrintersSchema = z.object({
  locations: z.array(
    z.object({
      locationId: uuidSchema,
      locationName: z.string(),
      /** Null: no Relay here, so nothing to print from (the terminals use the browser's print). */
      relay: z
        .object({
          name: z.string(),
          online: z.boolean(),
          lastSeenAt: z.string().nullable(),
          /** False: its software is too old to take printers from HQ (update it). */
          manageable: z.boolean(),
          /** When it last told HQ how its printers are. */
          reportedAt: z.string().nullable(),
        })
        .nullable(),
      printers: z.array(relayPrinterSchema),
      stations: z.array(z.object({ id: z.string(), name: z.string() })),
      /** Asked for in the last day: what waits for the Relay, and how the latest ones ended (newest first). */
      commands: z.array(
        z.object({
          id: uuidSchema,
          kind: z.enum(PRINTER_COMMAND_KINDS),
          printerId: uuidSchema,
          printerName: z.string(),
          status: z.enum(PRINTER_COMMAND_STATUSES),
          detail: z.string().nullable(),
          requestedByName: z.string(),
          createdAt: z.string(),
          finishedAt: z.string().nullable(),
        }),
      ),
    }),
  ),
});
export type HqPrinters = z.infer<typeof hqPrintersSchema>;

// ─── HQ data for the Relay (down-sync) ───────────────────────────────────────

/**
 * Everything the Relay needs from HQ to run its location offline, as one snapshot. The cloud versions it by
 * content (SHA-256 of its JSON), so a Relay that already holds the version gets `changed: false`.
 */
export const relaySnapshotSchema = z.object({
  location: z.object({
    id: uuidSchema,
    name: z.string(),
    timezone: z.string(),
    dayRolloverHour: z.number().int(),
    /** For receipts: first line, then city and postcode. */
    address: z.array(z.string()),
  }),
  business: z.object({
    id: uuidSchema,
    name: z.string(),
    legalName: z.string().nullable(),
    taxId: z.string().nullable(),
    currency: z.string(),
  }),
  /** Settings > Receipts (missing in a copy from before it existed: `DEFAULT_RECEIPT_SETTINGS`). */
  receipt: receiptSettingsSchema
    .extend({
      logo: receiptLogoSchema.nullable(),
      /** The second currency bills are printed with; null while it is off, left out by an older cloud. */
      second: printRateSchema.nullish(),
    })
    .optional(),
  /** The location's POS menu (archived items left out; items 86'd here kept, see unavailableItemIds). */
  menu: posMenuSchema,
  /** Items 86'd at this location in HQ (the Relay's own 86s, made on its kitchen screen, come on top). */
  unavailableItemIds: z.array(uuidSchema),
  /** Revenue account per menu item (from its category), copied onto order lines for the ledger. */
  revenueAccounts: z.record(z.string(), uuidSchema.nullable()),
  tables: z.array(diningTableSchema),
  /** How the areas are drawn (missing in a copy from before 0.1.11: all plain). */
  rooms: z.array(floorRoomSchema).optional(),
  /** Staff who can sign in here: active, with a PIN, scoped to this location, business or the org. */
  staff: z.array(
    z.object({
      membershipId: uuidSchema,
      userId: uuidSchema,
      displayName: z.string(),
      roleKey: z.string(),
      /** As HQ shows it (missing in a copy from before owners made their own roles). */
      roleName: z.string().optional(),
      permissions: z.array(z.string()),
      /** argon2id hash of the PIN: checked on the Relay when the internet is down. */
      pinHash: z.string(),
      /**
       * Job roles the person may clock in as today (names only, never pay; phase 6 slice 3). Missing in a copy kept
       * from before slice 3: read as none.
       */
      jobRoles: z
        .array(z.object({ id: uuidSchema, name: z.string(), isDefault: z.boolean() }))
        .optional(),
      /** Their published rota shifts here, this workweek and the next (phase 6 slice 5; never pay). */
      rota: z.array(myShiftSchema).optional(),
    }),
  ),
  /** The location's workweek start, 0 = Sunday (for "My week"; missing before phase 6 slice 5: Monday). */
  workweekStart: z.number().int().min(0).max(6).optional(),
  /** The location's automatic unpaid break for time worked (labour settings; missing before phase 6 slice 3). */
  breakPolicy: z
    .object({
      autoBreakMinutes: z.number().int().nullable(),
      autoBreakAfterMinutes: z.number().int().nullable(),
    })
    .optional(),
  /** Expense categories the drawer can pay (missing in a copy from before they existed: none offered). */
  expenseCategories: z.array(drawerExpenseCategorySchema).optional(),
  /** Tablets and kitchen screens of this location that are not revoked (token hashes only). */
  devices: z.array(
    z.object({
      id: uuidSchema,
      name: z.string(),
      kind: z.enum(['terminal', 'kds']),
      tokenHash: z.string(),
    }),
  ),
  /**
   * Tablets and kitchen screens HQ has revoked, anywhere in the organisation (hashes of their tokens): the Relay refuses
   * them, also one it paired itself. Sent to a Relay that asks for it (`revoked=1`).
   */
  revokedTokenHashes: z.array(z.string()).optional(),
});
export type RelaySnapshot = z.infer<typeof relaySnapshotSchema>;

export const relaySnapshotQuerySchema = z.object({
  since: z.string().max(64).optional(),
  /** The version of the customers it holds (`relayCustomersSchema`); left out by a Relay older than 0.1.6. */
  customers: z.string().max(64).optional(),
  /** It refuses what `revokedTokenHashes` names; left out by a Relay older than 0.1.11, which gets its copy without it. */
  revoked: z.literal('1').optional(),
});

// ─── HTTPS on the venue network (plan §12) ───────────────────────────────────

/** A Relay asks for a certificate for its own name with the public half of the TLS key it keeps. */
export const relayCertificateRequestSchema = z.object({
  /** ECDSA P-256 public key, SPKI PEM. */
  publicKey: z.string().min(1).max(1000),
});
export const relayCertificateSchema = z.object({
  /** The wildcard the certificate covers: `*.r<device id>.<domain>`. */
  name: z.string(),
  certificate: z.string(),
  /** The CA certificate that issued it. */
  ca: z.string(),
  notAfter: z.string(),
});
export type RelayCertificate = z.infer<typeof relayCertificateSchema>;

/** The hostname tablets use for a Relay at a LAN address: `192-168-1-20.r<id>.<domain>` (its certificate's wildcard). */
export function relayHostname(certificateName: string, address: string): string {
  return `${address.replaceAll('.', '-')}${certificateName.replace(/^\*/, '')}`;
}

/**
 * The cloud's order numbers for the location's latest trading days. The Relay numbers on from them, so orders
 * taken in the cloud before it was paired (or by a Relay it replaces) never share a number with its own.
 * Sent with every answer and left out of the version: they only grow while the Relay owns the location.
 */
export const relayOrderCountersSchema = z.array(
  z.object({ tradingDay: z.string(), lastNumber: z.number().int().nonnegative() }),
);
export type RelayOrderCounters = z.infer<typeof relayOrderCountersSchema>;

/**
 * Sent once, on a Relay's first HQ data answer (no `since`): the live data it takes over from the cloud (pos-core
 * `RelayTakeover`). Records pass through as they are; the Relay reads them with the pos-core types.
 */
const record = z.record(z.string(), z.unknown());

/** What waits in HQ (`sync_quarantine`) about a bill or a drawer, for a Relay that compares its own with it. */
export const relayWaitingSchema = z.object({
  /** The order or shift. */
  id: uuidSchema,
  /** An event of another Relay waits, or one of this Relay that came after the bill had changed elsewhere. */
  others: z.boolean(),
  /** An event of this Relay waits for some other reason: what it did is not in the record yet. */
  mine: z.boolean(),
  /** Bills, payments and cash movements HQ closed without booking them ("Keep Tably's version"). */
  dropped: z.array(z.string()),
});
export type RelayWaiting = z.infer<typeof relayWaitingSchema>;

export const relayTakeoverSchema = z.object({
  shift: z.object({ state: record, movements: z.array(record) }).nullable(),
  /** What waits in HQ about these bills and this drawer, and only where something does. */
  waiting: z.array(relayWaitingSchema).optional(),
  /** Time entries still open at the location (pos-core `TimeEntryState`; phase 6 slice 3). */
  timeEntries: z.array(record).optional(),
  /** The printers of the Relay this one replaces, as it last reported them. */
  printers: z.array(record).optional(),
  /** The second currency's rate of the bills taken over that were printed before (`KeptRate`). */
  receiptRates: z.array(keptRateSchema).optional(),
  moves: z.array(orderMoveSchema).optional(),
  /** What was said about the payments of the bills taken over (pos-core `PaymentCheckRecord`). */
  paymentChecks: z.array(record).optional(),
  /** The online orders among the bills taken over. */
  onlineOrders: z.array(onlineOrderSchema).optional(),
  orders: z.array(
    z.object({
      order: record,
      tickets: z.array(record),
      payments: z.array(z.object({ record, lines: z.array(record) })),
    }),
  ),
});
/** The takeover as sent (records untyped); pos-core `RelayTakeover` is the typed view of it. */
export type RelayTakeoverWire = z.infer<typeof relayTakeoverSchema>;

/** Bills a Relay compares in one request. */
export const RELAY_COMPARE_MAX = 50;

/**
 * What changed at the location without this Relay doing it (`GET /relay/news`): another Relay's changes that came in late, and
 * what HQ set aside or settled. Asked for when `othersMark` in the answer to a batch is another one than last time.
 */
export const relayNewsQuerySchema = z.object({
  /** `at` of the last answer; left out = since the Relay was paired. */
  since: z.iso.datetime().optional(),
});
export const relayNewsSchema = z.object({
  at: z.string(),
  /** `live`: open, or paid with food to finish. The others matter only to a Relay that has them. */
  orders: z.array(z.object({ id: uuidSchema, live: z.boolean() })),
  shiftIds: z.array(uuidSchema),
  timeEntryIds: z.array(uuidSchema),
});
export type RelayNews = z.infer<typeof relayNewsSchema>;

/**
 * A Relay asks how Tably has these records now (`POST /relay/compare`): the ones it kept from before it was paired again, or
 * those the news names.
 */
export const relayCompareSchema = z.object({
  orderIds: z.array(uuidSchema).max(RELAY_COMPARE_MAX),
  shiftIds: z.array(uuidSchema).max(RELAY_COMPARE_MAX),
  timeEntryIds: z.array(uuidSchema).max(200),
});
export type RelayCompare = z.infer<typeof relayCompareSchema>;

/** Only what Tably knows: one that is asked for and not in the answer is not there. */
export const relayComparedSchema = relayTakeoverSchema
  .pick({
    orders: true,
    receiptRates: true,
    moves: true,
    paymentChecks: true,
    onlineOrders: true,
  })
  .extend({
    waiting: z.array(relayWaitingSchema),
    shifts: z.array(z.object({ state: record, movements: z.array(record) })),
    /** As they are now, closed ones too. */
    timeEntries: z.array(record),
  });

export const relaySnapshotResponseSchema = z.discriminatedUnion('changed', [
  z.object({
    changed: z.literal(false),
    version: z.string(),
    orderCounters: relayOrderCountersSchema,
    customers: relayCustomersSchema.optional(),
  }),
  z.object({
    changed: z.literal(true),
    version: z.string(),
    snapshot: relaySnapshotSchema,
    orderCounters: relayOrderCountersSchema,
    customers: relayCustomersSchema.optional(),
    takeover: relayTakeoverSchema.optional(),
  }),
]);
export type RelaySnapshotResponse = z.infer<typeof relaySnapshotResponseSchema>;

// ─── tablets on the Relay (slice 4) ──────────────────────────────────────────

/**
 * What a Relay can do that one from before could not. The till turns what is missing off and says that the Relay needs an
 * update, for a tablet that kept a newer app than its Relay. The cloud can always do all of it.
 */
export const VENUE_FEATURES = ['place', 'delivery'] as const;
export type VenueFeature = (typeof VENUE_FEATURES)[number];

/** Where the POS / kitchen app is talking to: the cloud API (404 there) or a venue Relay. */
export const venueInfoSchema = z.object({
  mode: z.literal('relay'),
  relayName: z.string(),
  locationId: uuidSchema,
  locationName: z.string(),
  /**
   * The Relay's public key (RSA-OAEP, SPKI base64) for a manager's PIN typed while the Relay is out of reach: the tablet
   * keeps only what the Relay can open (`sealApproval` on the terminal, `approval-key.ts` on the Relay).
   */
  approvalKey: z.string().optional(),
  /** Missing from a Relay older than 0.1.11. */
  features: z.array(z.string()).optional(),
});
export type VenueInfo = z.infer<typeof venueInfoSchema>;

export const TABLET_KINDS = ['terminal', 'kds'] as const;

/** The Relay console asks for a one-time code (shown as a QR code) to pair a tablet. */
export const relayTabletCodeRequestSchema = z.object({
  name: z.string().trim().min(1).max(60),
  kind: z.enum(TABLET_KINDS),
});
export const relayTabletCodeSchema = z.object({
  code: z.string().regex(/^\d{6}$/),
  name: z.string(),
  kind: z.enum(TABLET_KINDS),
  expiresAt: z.string(),
  /** What the QR code holds: the app on the Relay, with the code to pair. */
  url: z.string(),
});
export type RelayTabletCode = z.infer<typeof relayTabletCodeSchema>;

/** A tablet or kitchen screen the Relay knows: paired in HQ (from the copy) or on the Relay. */
export const relayTabletSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  kind: z.enum(TABLET_KINDS),
  pairedOn: z.enum(['hq', 'relay']),
  lastSeenAt: z.string().nullable(),
});
export type RelayTablet = z.infer<typeof relayTabletSchema>;

// ─── up-sync: the Relay's events to the cloud (slice 5) ──────────────────────

/** A batch holds at most this many events and this many bytes of payload (plan §6). */
export const RELAY_BATCH_MAX_EVENTS = 200;
export const RELAY_BATCH_MAX_BYTES = 512 * 1024;

/**
 * One outbox event as sent: its gap-free number on this Relay, what it is about, when it happened (Relay clock)
 * and the event itself. The payload is checked when it is applied, so one bad event can be set aside
 * (quarantine) without refusing the whole batch.
 */
export const relayEventEnvelopeSchema = z.object({
  seq: z.number().int().positive(),
  type: z.string().min(1).max(60),
  aggregateId: z.string().max(80),
  occurredAt: z.iso.datetime({ offset: true }),
  payload: z.record(z.string(), z.unknown()),
});
export type RelayEventEnvelope = z.infer<typeof relayEventEnvelopeSchema>;

/** The Relay's software and automatic-update state, sent with every batch (HQ shows it per location). */
export const relaySoftwareSchema = z.object({
  version: z.string().max(60),
  /** Automatic updates on: running as the service with a release key. */
  autoUpdates: z.boolean(),
  /** Downloaded and checked, waiting to be installed. */
  staged: z.string().max(60).nullable(),
  /** Why the staged version waits. */
  waitingFor: z.array(z.enum(['drawer', 'outbox'])).max(2),
  lastCheckAt: z.iso.datetime({ offset: true }).nullable(),
  error: z.string().max(500).nullable(),
  /** Versions that failed their health check here and were rolled back. */
  failed: z.array(z.string().max(60)).max(50),
});
export type RelaySoftware = z.infer<typeof relaySoftwareSchema>;

export const relayEventBatchSchema = z.object({
  /** Consecutive seqs, oldest first. Empty: only report the queue (the Relay's heartbeat). */
  events: z.array(relayEventEnvelopeSchema).max(RELAY_BATCH_MAX_EVENTS),
  /** When the Relay sent it (its clock): the cloud measures the clock offset from it. */
  sentAt: z.iso.datetime({ offset: true }),
  /** What is still waiting on the Relay after this batch, for HQ's Relay card. */
  queue: z.object({
    pending: z.number().int().min(0),
    oldestAt: z.iso.datetime({ offset: true }).nullable(),
  }),
  /** Older Relays leave it out. */
  software: relaySoftwareSchema.optional(),
  /** Its printers and how they are (older Relays leave it out: HQ cannot manage theirs). */
  printers: z.array(relayPrinterSchema).max(100).optional(),
  /** What became of the printer changes and test prints HQ asked for. */
  printerResults: z.array(printerCommandResultSchema).max(200).optional(),
  /** Drawers HQ asked it to close, and how that ended. */
  closeResults: z.array(hqCloseResultSchema).max(50).optional(),
  /** Taps in HQ's kitchen pages, and how they ended. */
  kitchenResults: z.array(hqKitchenResultSchema).max(200).optional(),
});
export type RelayEventBatch = z.infer<typeof relayEventBatchSchema>;

export const relayEventAckSchema = z.object({
  /** Every event up to and including this seq has taken effect (applied or set aside) in the cloud. */
  lastSeq: z.number().int().min(0),
  applied: z.number().int(),
  /** Already applied before (a retry after a lost answer): nothing happened again. */
  skipped: z.number().int(),
  /** Set aside in this batch (the cloud could not apply them, or an earlier event of theirs is held). */
  quarantined: z.number().int(),
  /** Events of this Relay waiting in quarantine in all (the console shows an alert while there are any). */
  held: z.number().int(),
  receivedAt: z.string(),
  /** Printer changes and test prints HQ asked for and has no result of yet, oldest first (each is done once, by id). */
  printerCommands: z.array(printerCommandSchema).optional(),
  /** Drawers to close, asked for in HQ in the last minutes (each is done once, by id). */
  closeCommands: z.array(hqCloseCommandSchema).optional(),
  /** Taps in HQ's kitchen pages for this Relay to make (each is done once, by id). */
  kitchenCommands: z.array(hqKitchenCommandSchema).optional(),
  /** Somebody has one of those pages open: sync often. */
  kitchenWatched: z.boolean().optional(),
  /** Another one than last time: something changed at the location without this Relay (`GET /relay/news`). */
  othersMark: z.string().optional(),
});
export type RelayEventAck = z.infer<typeof relayEventAckSchema>;

/** Why an event is held behind an earlier event of the same order or shift. */
export const HELD_BEHIND = 'HELD_BEHIND';
/** Why an event of a replaced or revoked Relay is held: it was made after the revocation (plan §8.5). */
export const AFTER_REVOCATION = 'AFTER_REVOCATION';
/** Why an event is held: the bill was changed on another Relay, or in Tably, since this Relay last heard of it. */
export const CHANGED_ELSEWHERE = 'CHANGED_ELSEWHERE';

export const quarantinedEventSchema = z.object({
  id: uuidSchema,
  locationId: uuidSchema,
  relayId: uuidSchema,
  relayName: z.string(),
  seq: z.number().int(),
  type: z.string(),
  aggregateId: z.string(),
  /** What it is about, for whoever decides: the bill's number there, and the money it took, gave back or moved. */
  orderNumber: z.number().int().nullable(),
  moneyMinor: z.number().int().nullable(),
  occurredAt: z.string(),
  reasonCode: z.string(),
  reason: z.string(),
  status: z.enum(['open', 'replayed']),
  quarantinedAt: z.string(),
  lastTriedAt: z.string().nullable(),
  resolvedAt: z.string().nullable(),
  resolvedByName: z.string().nullable(),
  /** Closed without being booked, and why. */
  keptReason: z.string().nullable(),
  /** It may be closed that way: what it says is about a bill or drawer that went on elsewhere. */
  canKeep: z.boolean(),
});
export type QuarantinedEvent = z.infer<typeof quarantinedEventSchema>;

/** Audit log kinds. A change made on a Relay by someone HQ had already removed (plan §8.4). */
export const AUDIT_REMOVED_STAFF = 'relay.removed_staff';
/** Audit log kind: signed in or approved on a Relay with a PIN HQ had already changed (plan §8.4). */
export const AUDIT_OLD_PIN = 'relay.old_pin';

export const auditEntrySchema = z.object({
  id: uuidSchema,
  locationId: uuidSchema,
  kind: z.string(),
  membershipId: uuidSchema.nullable(),
  actorName: z.string().nullable(),
  summary: z.string(),
  details: z.record(z.string(), z.unknown()),
  relayName: z.string().nullable(),
  seq: z.number().int().nullable(),
  occurredAt: z.string(),
  createdAt: z.string(),
});
export type AuditEntry = z.infer<typeof auditEntrySchema>;

export const auditQuerySchema = z.object({
  locationId: uuidSchema.optional(),
  kind: z.string().max(64).optional(),
});

export const quarantineQuerySchema = z.object({
  locationId: uuidSchema.optional(),
  status: z.enum(['open', 'replayed', 'all']).default('open'),
});

/** "Keep Tably's version": close what waits without booking it. */
export const keepTablysSchema = z.object({
  reason: z.string().trim().min(1, 'Say why').max(300),
});

export const replayResultSchema = z.object({
  /** Applied now, in seq order (the event and those held behind it). */
  replayed: z.number().int(),
  /** Still in quarantine; `error` says why the first of them failed again. */
  stillHeld: z.number().int(),
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
  /** Closed without being booked. */
  kept: z.number().int().optional(),
});
export type ReplayResult = z.infer<typeof replayResultSchema>;

// ─── the Relay console overview (design relay-console-overview, slice 5) ─────

export const relayQueueItemSchema = z.object({
  seq: z.number().int(),
  type: z.string(),
  /** What it is about, as staff know it: "#12" (order number), "Drawer 1", a tablet or item name. */
  label: z.string(),
  /** The tablet or kitchen screen it came from. */
  source: z.string(),
  sizeBytes: z.number().int(),
  status: z.enum(['pending', 'sent']),
  occurredAt: z.string(),
});
export type RelayQueueItem = z.infer<typeof relayQueueItemSchema>;

export const relayNetworkDeviceSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  kind: z.enum(TABLET_KINDS),
  /** Signed in on it now (POS only), as of its last call. */
  staffName: z.string().nullable(),
  lastSeenAt: z.string().nullable(),
  online: z.boolean(),
});
export type RelayNetworkDevice = z.infer<typeof relayNetworkDeviceSchema>;

// --- printing (the printers themselves: further up) ---------------------------

export const relayPrintersSchema = z.object({
  printers: z.array(relayPrinterSchema),
  /** The HQ kitchen stations a printer can print for. */
  stations: z.array(z.object({ id: z.string(), name: z.string() })),
});
export type RelayPrinters = z.infer<typeof relayPrintersSchema>;

/** Printers needing attention: not answering, out of or low on paper, or holding failed jobs. */
export const printerNeedsAttention = (p: RelayPrinter): boolean =>
  p.state === 'offline' || p.state === 'paper_out' || p.state === 'paper_low' || p.failed > 0;

/** The terminal's Print button on a Relay: the bill goes to a receipt printer. */
export const printReceiptSchema = z.object({
  printerId: uuidSchema.optional(),
  /** This print, so that the same one sent again is not a copy. */
  printId: uuidSchema.optional(),
});
export const printQueuedSchema = z.object({
  jobIds: z.array(uuidSchema),
  printers: z.array(z.string()),
});
export type PrintQueued = z.infer<typeof printQueuedSchema>;

export const relayOverviewSchema = z.object({
  /** Pending events oldest first, then the latest sent ones (at most 10 in all). */
  queue: z.array(relayQueueItemSchema),
  devices: z.array(relayNetworkDeviceSchema),
  printers: z.array(relayPrinterSchema),
});
export type RelayOverview = z.infer<typeof relayOverviewSchema>;

/** Console > Sync: the outbox, a page at a time. What a change holds is never shown, only what it is about. */
export const relaySyncLogQuerySchema = z.object({
  show: z.enum(['pending', 'sent']).default('pending'),
  /** Waiting changes run oldest first, sent ones newest first: go on after this one. */
  after: z.coerce.number().int().positive().optional(),
});
export const relaySyncLogSchema = z.object({
  rows: z.array(relayQueueItemSchema.extend({ sentAt: z.string().nullable() })),
  more: z.boolean(),
  /** Sent changes still kept on this PC (30 days). */
  sent: z.number().int(),
});
export type RelaySyncLog = z.infer<typeof relaySyncLogSchema>;

/** Console > Software. */
export const relaySoftwareViewSchema = relaySoftwareSchema.extend({
  /** The release it goes back to when an update fails; null = the one the setup installed, or none yet. */
  previous: z.string().nullable(),
  startedAt: z.string(),
  node: z.string(),
  databaseBytes: z.number().int().nullable(),
});
export type RelaySoftwareView = z.infer<typeof relaySoftwareViewSchema>;

/** Console > Logs: made of messages and a few harmless fields; never a token, a PIN or a code (`log-book.ts`). */
export const relayLogEntrySchema = z.object({
  id: z.number().int(),
  at: z.string(),
  level: z.enum(['info', 'warning', 'error']),
  message: z.string(),
  detail: z.string().nullable(),
});
export type RelayLogEntry = z.infer<typeof relayLogEntrySchema>;
export const relayLogsSchema = z.object({ entries: z.array(relayLogEntrySchema) });

// ─── HQ: how each location's Relay is doing (sidebar Relay card, "All locations synced") ──

/** No signed call from a Relay for this long: HQ shows it offline (it checks in every 15 s). */
export const RELAY_OFFLINE_AFTER_MS = 2 * 60_000;

export const RELAY_SYNC_STATES = ['synced', 'pending', 'offline', 'attention'] as const;
export type RelaySyncState = (typeof RELAY_SYNC_STATES)[number];

export const relayLocationStatusSchema = z.object({
  relayId: uuidSchema,
  relayName: z.string(),
  locationId: uuidSchema,
  locationName: z.string(),
  /**
   * attention: events wait in quarantine; offline: no call for 2 minutes (trading locally); pending: events
   * still queued on the Relay; synced: nothing waiting.
   */
  state: z.enum(RELAY_SYNC_STATES),
  lastSeenAt: z.string().nullable(),
  /** When its last batch (or heartbeat) arrived. */
  lastSyncAt: z.string().nullable(),
  /** Queued on the Relay as of its last batch. */
  queuePending: z.number().int(),
  held: z.number().int(),
  tablets: z.number().int(),
  kitchenScreens: z.number().int(),
  /** The software it said it runs; null before it said. */
  version: z.string().nullable(),
});
export type RelayLocationStatus = z.infer<typeof relayLocationStatusSchema>;

/** The state of one Relay from what the cloud knows. */
export function relaySyncState(
  s: { lastSeenAt: string | null; queuePending: number; held: number },
  now: number,
): RelaySyncState {
  if (s.held > 0) return 'attention';
  if (!s.lastSeenAt || now - Date.parse(s.lastSeenAt) > RELAY_OFFLINE_AFTER_MS) return 'offline';
  return s.queuePending > 0 ? 'pending' : 'synced';
}

// --- Relay software updates (signed releases the Relay installs itself) -------

/** A Relay version: semantic versioning, `1.4.0` or `1.5.0-beta.2`. */
export const relayVersionSchema = z
  .string()
  .regex(/^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9A-Za-z.-]{1,40})?$/, 'Not a version like 1.4.0');

/**
 * Compare two versions (semver precedence): negative when `a` is older than `b`, 0 when equal. A pre-release
 * (`1.5.0-beta.2`) comes before its release (`1.5.0`).
 */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    const [core = '', pre] = v.split(/-(.*)/s, 2);
    return { core: core.split('.').map(Number), pre: pre ? pre.split('.') : [] };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < 3; i++) {
    const d = (x.core[i] ?? 0) - (y.core[i] ?? 0);
    if (d !== 0) return d;
  }
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn && Number(p) !== Number(q)) return Number(p) - Number(q);
    if (pn !== qn) return pn ? -1 : 1;
    if (p !== q) return p < q ? -1 : 1;
  }
  return 0;
}

/**
 * What a release signature covers: the version and the SHA-256 of the bundle. Signed offline with the Tably release
 * key (ed25519); the Relay checks it against the public key it shipped with, so the cloud only passes releases on and
 * cannot make one.
 */
export const relayUpdateSignedText = (version: string, sha256: string): string =>
  `tably-relay-update:v1\n${version}\n${sha256}`;

/** A release as published next to its bundle (`tably-relay-<version>.json`). */
export const relayReleaseSchema = z.object({
  version: relayVersionSchema,
  /** SHA-256 of the bundle, hex. */
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().positive(),
  /** ed25519 over `relayUpdateSignedText(version, sha256)`, base64. */
  signature: z.string().min(1).max(200),
  createdAt: z.string(),
});
export type RelayRelease = z.infer<typeof relayReleaseSchema>;

export const relayUpdateQuerySchema = z.object({ current: relayVersionSchema });

/** The newest release after the Relay's version, with the path of its bundle (a signed GET). */
export const relayUpdateSchema = z.discriminatedUnion('available', [
  z.object({ available: z.literal(false) }),
  relayReleaseSchema.extend({ available: z.literal(true), url: z.string() }),
]);
export type RelayUpdate = z.infer<typeof relayUpdateSchema>;

// --- update rollout (HQ: pilot locations first, then everyone, with a pause) ---

/**
 * Which release a Relay is offered (plan §10): none while paused; pilot locations get the newest release as soon as
 * it is published; every other location gets the newest release up to `everyoneVersion` (what HQ released to
 * everyone). Only versions newer than the Relay's own count. `releases` newest first.
 */
export function rolloutOffer(
  releases: readonly { version: string }[],
  current: string,
  rollout: { paused: boolean; everyoneVersion: string | null },
  pilot: boolean,
): string | null {
  if (rollout.paused) return null;
  const { everyoneVersion } = rollout;
  const allowed = pilot
    ? releases
    : releases.filter(
        (r) => everyoneVersion !== null && compareVersions(r.version, everyoneVersion) <= 0,
      );
  const next = allowed.find((r) => compareVersions(r.version, current) > 0);
  return next?.version ?? null;
}

export const RELAY_UPDATE_STATES = [
  'unknown',
  'off',
  'up_to_date',
  'available',
  'waiting',
  'paused',
  'rolled_back',
  'error',
] as const;
export type RelayUpdateState = (typeof RELAY_UPDATE_STATES)[number];

/**
 * One word for HQ: a Relay that has not reported (an older version) is unknown; updates off; rolled back (its last
 * offered version failed here); an error on the last check; waiting (downloaded, for the drawer or the outbox);
 * available (offered, downloads at its next check); paused (the rollout is paused and a newer release exists);
 * else up to date.
 */
export function relayUpdateState(
  software: RelaySoftware | null,
  offered: string | null,
  pausedWithNewer: boolean,
): RelayUpdateState {
  if (!software) return 'unknown';
  if (!software.autoUpdates) return 'off';
  if (software.staged) return 'waiting';
  if (software.error) return 'error';
  const lastFailed = software.failed.at(-1);
  if (lastFailed && compareVersions(lastFailed, software.version) > 0) return 'rolled_back';
  if (offered) return 'available';
  return pausedWithNewer ? 'paused' : 'up_to_date';
}

export const relayRolloutLocationSchema = z.object({
  locationId: uuidSchema,
  locationName: z.string(),
  pilot: z.boolean(),
  relay: z
    .object({
      relayId: uuidSchema,
      relayName: z.string(),
      lastSeenAt: z.string().nullable(),
      software: relaySoftwareSchema.nullable(),
    })
    .nullable(),
  /** The release this location's Relay is offered now. */
  offered: z.string().nullable(),
  state: z.enum(RELAY_UPDATE_STATES),
});
export type RelayRolloutLocation = z.infer<typeof relayRolloutLocationSchema>;

export const relayRolloutSchema = z.object({
  /** Published releases, newest first (the latest few). */
  releases: z.array(z.object({ version: z.string(), createdAt: z.string() })),
  /** The newest version released to every location (null: pilots only so far). */
  everyoneVersion: z.string().nullable(),
  paused: z.boolean(),
  updatedAt: z.string().nullable(),
  updatedByName: z.string().nullable(),
  /** The cloud has a releases folder (RELAY_UPDATES_DIR). */
  updatesConfigured: z.boolean(),
  /** Org-wide access: can pause, release to everyone and choose pilots. */
  canManage: z.boolean(),
  locations: z.array(relayRolloutLocationSchema),
});
export type RelayRollout = z.infer<typeof relayRolloutSchema>;

export const relayRolloutPatchSchema = z
  .object({
    paused: z.boolean().optional(),
    /** Release this version (a published one) to every location. */
    everyoneVersion: relayVersionSchema.nullable().optional(),
  })
  .refine((b) => b.paused !== undefined || b.everyoneVersion !== undefined, 'Nothing to change');

export const relayPilotSchema = z.object({ pilot: z.boolean() });
