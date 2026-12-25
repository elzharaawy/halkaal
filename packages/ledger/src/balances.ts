import type { AccountType } from '@tably/domain';
import type { Account, PostedJournalEntry } from './types';

/** Assets and expenses increase with debits; liabilities, equity and revenue with credits. */
export function normalSide(type: AccountType): 'debit' | 'credit' {
  return type === 'asset' || type === 'expense' ? 'debit' : 'credit';
}

export interface TrialBalanceRow {
  readonly accountId: string;
  readonly code: string;
  readonly name: string;
  readonly type: AccountType;
  readonly debitMinor: number;
  readonly creditMinor: number;
  /** Balance on the account's normal side (positive = normal). */
  readonly balanceMinor: number;
}

export interface TrialBalance {
  readonly rows: readonly TrialBalanceRow[];
  readonly totalDebitMinor: number;
  readonly totalCreditMinor: number;
  readonly balanced: boolean;
}

export function trialBalance(
  entries: readonly PostedJournalEntry[],
  accounts: readonly Account[],
): TrialBalance {
  const totals = new Map<string, { debit: number; credit: number }>();
  for (const entry of entries) {
    for (const line of entry.lines) {
      const t = totals.get(line.accountId) ?? { debit: 0, credit: 0 };
      t.debit += line.debitMinor;
      t.credit += line.creditMinor;
      totals.set(line.accountId, t);
    }
  }

  const rows = [...accounts]
    .sort((a, b) => a.code.localeCompare(b.code))
    .filter((a) => totals.has(a.id))
    .map((a) => {
      const t = totals.get(a.id)!;
      const net = t.debit - t.credit;
      return {
        accountId: a.id,
        code: a.code,
        name: a.name,
        type: a.type,
        debitMinor: t.debit,
        creditMinor: t.credit,
        balanceMinor: onNormalSide(a.type, net),
      };
    });

  const totalDebitMinor = rows.reduce((s, r) => s + r.debitMinor, 0);
  const totalCreditMinor = rows.reduce((s, r) => s + r.creditMinor, 0);
  return {
    rows,
    totalDebitMinor,
    totalCreditMinor,
    balanced: totalDebitMinor === totalCreditMinor,
  };
}

export function accountBalance(account: Account, entries: readonly PostedJournalEntry[]): number {
  let net = 0;
  for (const entry of entries) {
    for (const line of entry.lines) {
      if (line.accountId === account.id) net += line.debitMinor - line.creditMinor;
    }
  }
  return onNormalSide(account.type, net);
}

/** Net debit-minus-credit expressed on the account's normal side, never -0. */
function onNormalSide(type: AccountType, netDebitMinor: number): number {
  const value = normalSide(type) === 'debit' ? netDebitMinor : -netDebitMinor;
  return value === 0 ? 0 : value;
}

/** Debits and credits of one line, as the general ledger lists them. */
export interface LedgerAmounts {
  readonly debitMinor: number;
  readonly creditMinor: number;
}

/** What a line does to a balance kept on the account's normal side. */
export function lineEffect(type: AccountType, line: LedgerAmounts): number {
  return onNormalSide(type, line.debitMinor - line.creditMinor);
}

/**
 * Balances after each line of a general ledger listed **newest first**, walking back from the closing balance (so
 * a page of the newest lines needs no older ones). Returns the balance after each line, in the same order.
 */
export function balancesNewestFirst(
  type: AccountType,
  closingMinor: number,
  lines: readonly LedgerAmounts[],
): number[] {
  const out: number[] = [];
  let balance = closingMinor;
  for (const line of lines) {
    out.push(balance === 0 ? 0 : balance);
    balance -= lineEffect(type, line);
  }
  return out;
}

export interface AccountTotals {
  readonly accountId: string;
  readonly code: string;
  readonly name: string;
  readonly type: AccountType;
  readonly debitMinor: number;
  readonly creditMinor: number;
}

export interface NetTrialBalance {
  /** Each account's balance in one column: debit when debits exceed credits, else credit. Zero balances left out. */
  readonly rows: readonly AccountTotals[];
  readonly totalDebitMinor: number;
  readonly totalCreditMinor: number;
  readonly balanced: boolean;
}

/** The trial balance as accountants print it: net balances by code, one column each. */
export function netTrialBalance(totals: readonly AccountTotals[]): NetTrialBalance {
  const rows = [...totals]
    .sort((a, b) => a.code.localeCompare(b.code))
    .map((t) => {
      const net = t.debitMinor - t.creditMinor;
      return { ...t, debitMinor: net > 0 ? net : 0, creditMinor: net < 0 ? -net : 0 };
    })
    .filter((r) => r.debitMinor !== 0 || r.creditMinor !== 0);
  const totalDebitMinor = rows.reduce((s, r) => s + r.debitMinor, 0);
  const totalCreditMinor = rows.reduce((s, r) => s + r.creditMinor, 0);
  return {
    rows,
    totalDebitMinor,
    totalCreditMinor,
    balanced: totalDebitMinor === totalCreditMinor,
  };
}
