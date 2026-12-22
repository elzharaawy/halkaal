import { schema } from '@tably/db/pg';
import { PLAN_KEYS, type PlanKey } from '@tably/domain';
import { eq } from 'drizzle-orm';
import type { Db } from '../db';

/**
 * Tably's operator sets a plan's real price (phase 7 §14.5). Runs as the schema owner (`tably_app` cannot write
 * `plans`); clears the placeholder flag and records who and when. Not reachable from the API.
 */
export async function setPlanPrice(
  db: Db,
  input: { key: string; priceMinor: number; by: string; processorPriceId?: string | null },
): Promise<void> {
  if (!PLAN_KEYS.includes(input.key as PlanKey))
    throw new Error(`Unknown plan "${input.key}" (plans: ${PLAN_KEYS.join(', ')})`);
  if (!Number.isSafeInteger(input.priceMinor) || input.priceMinor <= 0)
    throw new Error('The price must be more than $0.00');
  const updated = await db
    .update(schema.plans)
    .set({
      priceMinor: input.priceMinor,
      priceIsPlaceholder: false,
      priceSetAt: new Date(),
      priceSetBy: input.by,
      ...(input.processorPriceId !== undefined ? { processorPriceId: input.processorPriceId } : {}),
    })
    .where(eq(schema.plans.key, input.key))
    .returning({ key: schema.plans.key });
  if (updated.length === 0) throw new Error(`Plan "${input.key}" is not in the database`);
}
