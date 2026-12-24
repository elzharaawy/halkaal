import { schema } from '@tably/db/pg';
import type { ReportHeader } from '@tably/domain';
import { eq } from 'drizzle-orm';
import type { Tx } from '../db';
import { scheduleClock } from './schedules';

const { businesses, photos } = schema;

/** The names, clock and logo above a report's Excel and PDF files. The caller has checked who asks. */
export async function loadReportHeader(
  tx: Tx,
  businessId: string,
  locationId: string | null,
): Promise<ReportHeader> {
  const [business] = await tx
    .select({ name: businesses.name, logo: photos.full })
    .from(businesses)
    .leftJoin(photos, eq(photos.id, businesses.receiptLogoId))
    .where(eq(businesses.id, businessId));
  const { name, timezone } = await scheduleClock(tx, { businessId, locationId });
  return {
    businessName: business?.name ?? '',
    locationName: name,
    timezone,
    logo: business?.logo?.toString('base64') ?? null,
  };
}
