import type { FastifyInstance } from 'fastify';
import {
  constants,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  privateDecrypt,
  type KeyObject,
} from 'node:crypto';
import { z } from 'zod';
import { RelayError } from './auth';
import { COMMAND_HEADER } from './commands';
import type { RelayDb } from './db';
import { getMeta, setMeta } from './meta';
import { answerRefused } from './refused-approvals';
import type { Store } from './store';

/*
 * A manager's PIN typed on a tablet while this Relay is out of reach. The tablet cannot check it (it never holds PIN
 * hashes) and must not keep it readable, so it seals it with this Relay's public key (GET /venue) and queues that; the
 * PIN is opened and checked here when the change arrives. What was sealed names the manager and the change (its command
 * id), so it cannot be used for anything else.
 */

const KEY = 'approval_key';
const sealedSchema = z.object({ m: z.uuid(), p: z.string().regex(/^\d{4,6}$/), c: z.string() });

export class ApprovalKey {
  /** SPKI, base64: what tablets seal with. */
  readonly publicKey: string;

  private constructor(private readonly key: KeyObject) {
    this.publicKey = createPublicKey(key)
      .export({ type: 'spki', format: 'der' })
      .toString('base64');
  }

  static async load(db: RelayDb): Promise<ApprovalKey> {
    let pem = await getMeta(db, KEY);
    if (!pem) {
      pem = generateKeyPairSync('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      }).privateKey;
      await setMeta(db, KEY, pem);
    }
    return new ApprovalKey(createPrivateKey(pem));
  }

  /** The PIN inside a sealed approval of this manager for this change, or null. */
  open(sealed: string, membershipId: string, commandId: string): string | null {
    try {
      const text = privateDecrypt(
        { key: this.key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
        Buffer.from(sealed, 'base64'),
      ).toString();
      const o = sealedSchema.parse(JSON.parse(text));
      return o.m === membershipId && o.c === commandId ? o.p : null;
    } catch {
      return null;
    }
  }
}

/**
 * Opens a sealed approval before the route reads the request, so routes only know typed PINs. One that cannot be opened
 * is taken out: the route refuses the change (`authoriseQueued`) and tells a manager.
 */
export function registerSealedApprovals(app: FastifyInstance, key: ApprovalKey, store: Store) {
  app.addHook('preHandler', async (req) => {
    const body = req.body as { approval?: { membershipId?: unknown; sealed?: unknown } } | null;
    const a = body?.approval;
    if (!a || typeof a.sealed !== 'string') return;
    const membershipId = String(a.membershipId);
    const commandId = String(req.headers[COMMAND_HEADER]);
    if (!z.uuid().safeParse(commandId).success)
      throw new RelayError(403, 'APPROVAL_REQUIRED', 'The approval could not be read');
    await answerRefused(store, commandId);
    const pin = key.open(a.sealed, membershipId, commandId);
    req.sealedApproval = { membershipId, commandId, opened: pin !== null };
    if (pin) body.approval = { membershipId, pin } as typeof a;
    else delete body.approval;
  });
}
