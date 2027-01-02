export const LEDGER_ERROR_CODES = [
  'TOO_FEW_LINES',
  'INVALID_AMOUNT',
  'BOTH_SIDES',
  'NO_SIDE',
  'UNBALANCED',
  'CURRENCY_MISMATCH',
  'UNKNOWN_ACCOUNT',
  'INACTIVE_ACCOUNT',
  'BUSINESS_MISMATCH',
  'INVALID_DATE',
  'MISSING_DESCRIPTION',
  'SYSTEM_ACCOUNT',
  'NOTHING_TO_MOVE',
  'MORE_THAN_BALANCE',
] as const;
export type LedgerErrorCode = (typeof LEDGER_ERROR_CODES)[number];

export class LedgerError extends Error {
  override name = 'LedgerError';
  constructor(
    readonly code: LedgerErrorCode,
    message: string,
    readonly lineIndex?: number,
  ) {
    super(message);
  }
}
