import {
  CARD_CASH_CODE,
  CASH_FLOW_LABEL,
  CASH_FLOW_PARTS,
  cashFlowKindOf,
  type AccountType,
  type CashFlowKind,
  type CashFlowPart,
} from '@tably/domain';
import { isSystemAccount } from './chart';

/*
 * The cash flow statement by the direct method. Entries balance, so what one does to cash is exactly what its other lines
 * add up to (credits less debits): each of those lines counts for its own account, and nothing is divided or guessed.
 */

export interface CashAccount {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly type: AccountType;
  readonly cashFlow: CashFlowKind | null;
  readonly isSystem?: boolean;
}

/** The other lines of the entries that touch cash, added up. */
export interface CashMovement {
  readonly accountId: string;
  /** The entry is a sale or a refund: on 1050 and 1060 that is money put on accounts, anything else is people paying. */
  readonly bySale: boolean;
  /** Credits less debits: what these lines did to cash. */
  readonly amountMinor: number;
}

export interface CashFlowLine {
  /** The account, or a part of it (`<id>:charged`, `<id>:paid`). */
  readonly key: string;
  readonly code: string;
  readonly label: string;
  readonly amountMinor: number;
}

export const GUEST_LINES = { charged: 'Put on guests’ accounts', paid: 'Paid by guests' } as const;
export const STAFF_LINES = { charged: 'Put on staff accounts', paid: 'Paid by staff' } as const;
/** What people owe is two lines each: what was sold on account, and what was paid. */
const OWED_LINES: Readonly<Record<string, typeof GUEST_LINES | typeof STAFF_LINES>> = {
  '1050': GUEST_LINES,
  '1060': STAFF_LINES,
};

/** Sales first, then their tax, then what guests and staff owe, then the rest by code. */
const rank = (a: CashAccount) =>
  a.type === 'revenue' ? 0 : a.code === '2100' ? 1 : a.code in OWED_LINES ? 2 : 3;

/** What a line is called; in two parts on 1050 and 1060. */
export function cashLineOf(
  a: Pick<CashAccount, 'id' | 'code' | 'name' | 'isSystem'>,
  bySale: boolean,
) {
  // a business may use the code for an account of its own
  const lines = isSystemAccount(a) ? OWED_LINES[a.code] : undefined;
  if (!lines) return { key: a.id, code: a.code, label: `${a.code} ${a.name}` };
  const part = bySale ? 'charged' : 'paid';
  return { key: `${a.id}:${part}`, code: a.code, label: lines[part] };
}

export interface CashFlowSection {
  readonly key: CashFlowPart;
  readonly label: string;
  readonly lines: readonly CashFlowLine[];
  readonly totalMinor: number;
}

/** The three parts. An account that is cash but left out of this look counts as operating, like any other account. */
export function cashFlowSections(
  accounts: readonly CashAccount[],
  movements: readonly CashMovement[],
): CashFlowSection[] {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const lines = new Map<string, { account: CashAccount; line: CashFlowLine }>();
  for (const m of movements) {
    const account = byId.get(m.accountId);
    if (!account) throw new Error(`No account ${m.accountId} in the chart`);
    const line = cashLineOf(account, m.bySale);
    const amountMinor = (lines.get(line.key)?.line.amountMinor ?? 0) + m.amountMinor;
    lines.set(line.key, { account, line: { ...line, amountMinor } });
  }
  const sorted = [...lines.values()].sort(
    (a, b) =>
      rank(a.account) - rank(b.account) ||
      a.account.code.localeCompare(b.account.code) ||
      a.line.key.localeCompare(b.line.key),
  );
  return CASH_FLOW_PARTS.map((key) => {
    const own = sorted.filter(({ account }) => {
      const kind = cashFlowKindOf(account);
      return (kind === 'cash' ? 'operating' : kind) === key;
    });
    return {
      key,
      label: CASH_FLOW_LABEL[key],
      lines: own.map((l) => l.line).filter((l) => l.amountMinor !== 0),
      totalMinor: own.reduce((n, l) => n + l.line.amountMinor, 0),
    };
  });
}

/** What the cash accounts hold (debits less credits), card payments not yet paid out apart. */
export function cashHeld(
  accounts: readonly Pick<CashAccount, 'id' | 'code'>[],
  balances: ReadonlyMap<string, number>,
) {
  let cashMinor = 0;
  let cardMinor = 0;
  for (const a of accounts) {
    const held = balances.get(a.id) ?? 0;
    if (a.code === CARD_CASH_CODE) cardMinor += held;
    else cashMinor += held;
  }
  return { cashMinor, cardMinor, totalMinor: cashMinor + cardMinor };
}
