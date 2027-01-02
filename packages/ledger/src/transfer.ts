import type { AccountType } from '@tably/domain';
import { isSystemAccount } from './chart';
import { LedgerError } from './errors';
import type { ManualLine } from './manual';

/**
 * Accounts a balance transfer never touches beside Tably's own (`isSystemAccount`): those a record stands behind (the drawer's count, the sales
 * tax report, supplier bills, payroll, and the register of fixed assets, found by `purpose`), or the record and the books would differ.
 */
export const NO_TRANSFER_CODES: readonly string[] = ['1000', '2100', '2300', '2410', '2420'];

export const canTransfer = (a: {
  code: string;
  type: AccountType;
  isActive: boolean;
  isSystem?: boolean;
  /** What Tably uses it for: fixed assets, whatever its code. */
  purpose?: string | null;
}): boolean =>
  a.isActive &&
  !isSystemAccount(a) &&
  !a.purpose &&
  (a.type === 'asset' || a.type === 'liability' || a.type === 'equity') &&
  !NO_TRANSFER_CODES.includes(a.code);

export interface TransferPart {
  readonly accountId: string;
  /** On the account's normal side; below zero = on its other side (an overdrawn bank). */
  readonly balanceMinor: number;
  /** How much of it moves: more than zero, at most the balance. */
  readonly amountMinor: number;
}

/** A transfer's lines: one per account it empties or lowers, then the one it all goes to. All accounts have one type. */
export function transferLines(
  type: AccountType,
  from: readonly TransferPart[],
  toAccountId: string,
): ManualLine[] {
  /** `signed` more on the account's normal side. */
  const line = (accountId: string, signed: number): ManualLine => {
    const debit = type === 'asset' ? signed : -signed;
    return {
      accountId,
      debitMinor: Math.max(0, debit),
      creditMinor: Math.max(0, -debit),
      memo: null,
    };
  };
  let moved = 0;
  const lines = from.map((p) => {
    if (p.balanceMinor === 0) throw new LedgerError('NOTHING_TO_MOVE', 'One account holds nothing');
    if (p.amountMinor <= 0 || p.amountMinor > Math.abs(p.balanceMinor))
      throw new LedgerError('MORE_THAN_BALANCE', 'That is more than the account holds');
    const signed = Math.sign(p.balanceMinor) * p.amountMinor;
    moved += signed;
    return line(p.accountId, 0 - signed);
  });
  if (moved === 0)
    throw new LedgerError('NOTHING_TO_MOVE', 'These accounts cancel out: nothing would move');
  return [...lines, line(toAccountId, moved)];
}
