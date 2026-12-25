import { type Approval } from '@tably/domain';
import type { FastifyRequest } from 'fastify';
import type { AuthService } from './auth/service';
import { AppError, forbidden } from './errors';

/**
 * Who may do something needing `permission`: the signed-in person, or a manager approving it with
 * their PIN on this terminal. Returns the approver's name (null when no approval was needed). The PIN
 * check runs, and counts failures, in its own transaction.
 */
export function makeAuthorise(auth: AuthService) {
  return async (
    req: FastifyRequest,
    permission: string,
    approval: Approval | undefined,
  ): Promise<string | null> => {
    if (req.user.perms.includes(permission)) return null;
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
    return approver.displayName;
  };
}
