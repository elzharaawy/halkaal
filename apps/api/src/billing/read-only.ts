import { accessOf } from '@tably/domain';
import type { FastifyRequest } from 'fastify';
import { withTenant, type Db } from '../db';
import { AppError } from '../errors';
import { loadSubscription } from './plans';

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * HQ becomes read-only once a subscription is 14 days past due or cancelled (phase 7 §14.6). Only HQ sign-ins are
 * checked, and only changes: reading and exporting stay open, routes marked `readOnlyOk` (paying the bill, the
 * processor's webhooks) and signing in or out work, and terminal, KDS and Relay requests (orders, payments, clocking
 * in and out) are never refused for billing. Answers 409 `READ_ONLY`.
 */
export function readOnlyGuard(db: Db) {
  return async (req: FastifyRequest) => {
    if (READS.has(req.method) || req.routeOptions.config?.readOnlyOk) return;
    if (req.routeOptions.url?.includes('/auth/')) return;
    if (!req.headers.authorization) return;
    try {
      await req.jwtVerify();
    } catch {
      return; // the route answers 401 itself
    }
    const c = req.user;
    if (c.typ !== 'user') return;
    const access = await withTenant(db, c.org, async (tx) => {
      try {
        return accessOf((await loadSubscription(tx, c.org)).state, new Date());
      } catch {
        return 'full' as const;
      }
    });
    if (access === 'read_only')
      throw new AppError(409, 'READ_ONLY', 'HQ is read-only until the subscription is paid');
  };
}
