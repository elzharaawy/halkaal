import { schema } from '@tably/db/pg';
import { compareVersions } from '@tably/domain';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { Tx } from '../db';

const { devices, relayStreams } = schema;

/** This Relay runs `version` or a later one; false when it has not said yet. */
export const isAtLeast = (has: string | null | undefined, version: string): boolean =>
  !!has && compareVersions(has, version) >= 0;

/** Which of these locations have a Relay, and whether it is older than `version` (or has not said which it runs). */
export async function relayAges(
  tx: Tx,
  locationIds: readonly string[],
  version: string,
): Promise<Map<string, { older: boolean }>> {
  if (locationIds.length === 0) return new Map();
  const rows = await tx
    .select({ locationId: devices.locationId, version: relayStreams.softwareVersion })
    .from(devices)
    .leftJoin(relayStreams, eq(relayStreams.deviceId, devices.id))
    .where(
      and(
        inArray(devices.locationId, [...locationIds]),
        eq(devices.kind, 'relay'),
        isNull(devices.revokedAt),
      ),
    );
  return new Map(rows.map((r) => [r.locationId, { older: !isAtLeast(r.version, version) }]));
}
