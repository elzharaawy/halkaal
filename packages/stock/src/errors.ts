/**
 * A stock rule said no. `statusCode` is the HTTP status the API answers with (400 for a bad request, 409 when the
 * state forbids it); `code` goes into `error.code`. Same shape as pos-core's `PosError`.
 */
export class StockError extends Error {
  override name = 'StockError';
  constructor(
    readonly statusCode: 400 | 409,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const badRequest = (code: string, message: string) => new StockError(400, code, message);
export const conflict = (code: string, message: string) => new StockError(409, code, message);
