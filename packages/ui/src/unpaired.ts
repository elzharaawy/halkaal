/**
 * Why a tablet or kitchen screen is not let in any more: HQ revoked it, or whoever it talks to does not know it (the cloud,
 * and a Relay older than 0.1.11, say no more than that).
 */
export type Unpaired = 'revoked' | 'unknown';

/** Null: an answer that says nothing about the device itself, such as a session that ended. */
export const unpairedBy = (status: number, code: string | undefined): Unpaired | null =>
  status !== 401
    ? null
    : code === 'DEVICE_REVOKED'
      ? 'revoked'
      : code === 'DEVICE_UNAUTHORIZED'
        ? 'unknown'
        : null;
