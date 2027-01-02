import { schema } from '@tably/db/pg';
import { eq } from 'drizzle-orm';
import { conflict } from './authz';
import type { Tx } from './db';

const { locations } = schema;

/**
 * A head office carries overheads only (phase 5 §6): no tables, orders, drawer, tablets, Relay or stock. Routes that
 * start any of those at a location call this first (409 `HEAD_OFFICE`). Supplier bills and manual entries are fine.
 */
export async function assertVenue(tx: Tx, locationId: string): Promise<void> {
  const [row] = await tx
    .select({ kind: locations.kind })
    .from(locations)
    .where(eq(locations.id, locationId));
  if (row?.kind === 'head_office')
    throw conflict(
      'This is the head office: it has no tables, tills, devices or stock',
      'HEAD_OFFICE',
    );
}
