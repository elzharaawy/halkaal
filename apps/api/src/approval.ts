import { type Approval } from '@tably/domain';
import type { FastifyRequest } from 'fastify';
import type { AuthService } from './auth/service';
import { AppError, forbidden } from './errors';

export interface Approver {
  readonly userId: string;
  readonly name: string;
}

/**
 * Who may do something needing `permission`: the signed-in person, or a manager approving it with
 * their PIN on this terminal. Returns the approver (null when no approval was needed). With `checkAlways`
 * a PIN that came along is checked also when the signed-in person may do it themselves. The PIN check
 * runs, and counts failures, in its own transaction.
 */
export function makeApprover(auth: AuthService) {
  return async (
    req: FastifyRequest,
    permission: string,
    approval: Approval | undefined,
    checkAlways = false,
  ): Promise<Approver | null> => {
    if (req.user.perms.includes(permission) && !(checkAlways && approval)) return null;
    if (!approval)
      throw new AppError(403, 'APPROVAL_REQUIRED', 'A manager must approve this with their PIN');
    if (!req.user.bid || !req.user.lid)
      throw forbidden('Manager approval works on a terminal', 'APPROVAL_REQUIRED');
    const approver = await auth.approve(
      { orgId: req.user.org, businessId: req.user.bid, locationId: req.user.lid },
      approval.membershipId,
      approval.pin,
      permission,
    );
    return { userId: approver.userId, name: approver.displayName };
  };
}

/** The same, for whoever only writes the name down. */
export function makeAuthorise(auth: AuthService) {
  const approverOf = makeApprover(auth);
  return async (req: FastifyRequest, permission: string, approval: Approval | undefined) =>
    (await approverOf(req, permission, approval))?.name ?? null;
}
