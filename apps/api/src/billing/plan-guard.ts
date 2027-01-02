import type { Feature } from '@tably/domain';
import type { FastifyRequest } from 'fastify';
import { withTenant, type Db } from '../db';
import { hasFeatureData, loadSubscription, notInPlan } from './plans';

declare module 'fastify' {
  interface FastifyContextConfig {
    /** The plan feature this route belongs to: `planGuard` refuses it to HQ when the plan leaves the feature out. */
    feature?: Feature;
  }
}

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Routes marked `config: { feature }` when the plan leaves that feature out: changes are refused, and so is reading,
 * unless the organisation has records there from before (after a downgrade it can still view and export them). 403
 * `NOT_IN_PLAN`. Runs before validation, so the answer does not depend on the request. Like `readOnlyGuard`, only HQ
 * sign-ins are checked: terminals, kitchen displays and Relays are never refused for billing. A plan that includes the
 * feature but is unpaid is `readOnlyGuard`'s business.
 */
export function planGuard(db: Db) {
  return async (req: FastifyRequest) => {
    const feature = req.routeOptions.config?.feature;
    if (!feature || !req.headers.authorization) return;
    try {
      await req.jwtVerify();
    } catch {
      return; // the route answers 401 itself
    }
    const c = req.user;
    if (c.typ !== 'user') return;
    await withTenant(db, c.org, async (tx) => {
      const { plan } = await loadSubscription(tx, c.org);
      if (plan.features.includes(feature)) return;
      if (READS.has(req.method) && (await hasFeatureData(tx, feature))) return;
      throw notInPlan(feature, plan);
    });
  };
}
