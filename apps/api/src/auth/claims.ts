import type { TokenType } from '@tably/domain';

/** Claims carried in Tably access tokens (JWT). */
export interface AccessClaims {
  /** user id */
  sub: string;
  typ: TokenType;
  org: string;
  /** membership id */
  mid: string;
  bid: string | null;
  lid: string | null;
  role: string;
  perms: string[];
  /** The person's `users.session_epoch` when it was issued (user tokens): a password change makes it old. */
  ep?: number;
  /** device id, for staff tokens issued on a terminal */
  did?: string;
  /** When it was signed, in seconds. */
  iat?: number;
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: AccessClaims;
    user: AccessClaims;
  }
}
