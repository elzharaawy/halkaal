import type { Approval } from '@tably/domain';
import { ApiError, relayLink } from './api';

/** A manager's approval as it waits in the queue: the PIN only the Relay can read, for this one change. */
export interface SealedApproval {
  membershipId: string;
  sealed: string;
}

const bytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

/**
 * Seal a PIN typed while the Relay is out of reach. The tablet cannot check it (it holds no PIN hashes) and never
 * keeps it readable: only the Relay opens it, checks it, and accepts it for this change alone (`commandId`).
 */
export async function sealApproval(approval: Approval, commandId: string): Promise<SealedApproval> {
  const spki = relayLink.approvalKey();
  // `crypto.subtle` exists on HTTPS and localhost only, which is how a venue's Relay is served.
  if (!spki || !globalThis.crypto?.subtle)
    throw new ApiError(
      0,
      'NEEDS_RELAY',
      'This needs a manager’s PIN, and this tablet cannot keep one safely until it has reached the Relay once.',
    );
  const algorithm = { name: 'RSA-OAEP', hash: 'SHA-256' };
  const key = await crypto.subtle.importKey('spki', bytes(spki), algorithm, false, ['encrypt']);
  const text = JSON.stringify({ m: approval.membershipId, p: approval.pin, c: commandId });
  const sealed = await crypto.subtle.encrypt(algorithm, key, new TextEncoder().encode(text));
  return {
    membershipId: approval.membershipId,
    sealed: btoa(String.fromCharCode(...new Uint8Array(sealed))),
  };
}
