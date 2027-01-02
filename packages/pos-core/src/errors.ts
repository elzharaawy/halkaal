/**
 * A business rule said no. `statusCode` is the HTTP status both the API and the Relay answer with
 * (400 for a bad request, 403 when a manager must approve, 409 when the order's state forbids it); `code` goes into `error.code`.
 */
export class PosError extends Error {
  override name = 'PosError';
  constructor(
    readonly statusCode: 400 | 403 | 409,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export const badRequest = (code: string, message: string) => new PosError(400, code, message);
export const conflict = (code: string, message: string) => new PosError(409, code, message);
