import type { StockReconciliation } from '@tably/domain';
import { Button } from '@tably/ui';
import { AlertTriangle, Check } from 'lucide-react';
import { useFetcher } from 'react-router';
import { usePermissions } from './bits';

const ago = (iso: string) => {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
};

const headline = (problems: StockReconciliation['problems']) => {
  const isSales = (what: string) => what === 'sales_vs_ledger' || what === 'rollup_vs_fresh';
  const sales = problems.some((p) => isSales(p.what));
  const isCredit = (what: string) =>
    what === 'guest_credit_vs_ledger' || what === 'staff_credit_vs_ledger';
  const credit = problems.some((p) => isCredit(p.what));
  const whose = problems.some((p) => p.what === 'guest_credit_vs_ledger')
    ? 'Guest credit'
    : 'Staff credit';
  const suppliers = problems.some((p) => p.what === 'supplier_debt_vs_ledger');
  const assets = problems.some((p) => p.what === 'fixed_assets_vs_ledger');
  const stock = problems.some(
    (p) =>
      !isSales(p.what) &&
      !isCredit(p.what) &&
      p.what !== 'supplier_debt_vs_ledger' &&
      p.what !== 'fixed_assets_vs_ledger',
  );
  if (assets)
    return credit || sales || stock || suppliers
      ? 'Fixed assets and other figures disagree with the books'
      : 'Fixed assets and the books disagree';
  if (suppliers)
    return credit || sales || stock
      ? 'What suppliers are owed and other figures disagree with the books'
      : 'What suppliers are owed and the books disagree';
  if (credit)
    return sales || stock
      ? `${whose} and other figures disagree with the books`
      : `${whose} and the books disagree`;
  if (sales && stock) return 'Stock, sales and the books disagree';
  return sales ? 'Sales and the books disagree' : 'Stock and the books disagree';
};

/**
 * The stock reconciliation behind the HQ notice (slice 8): a warning when stock levels, movements and the books
 * disagree (and, phase 5, when the sales report and the books do), otherwise (with `quiet` off) one line saying when they last matched. Posts `intent=reconcile` to the
 * page's own action.
 */
export function StockNotice({
  reconciliation,
  locationId,
  quiet = false,
}: {
  reconciliation: StockReconciliation | null;
  locationId: string;
  quiet?: boolean;
}) {
  const fetcher = useFetcher();
  const canManage = usePermissions().includes('inventory:manage');
  const busy = fetcher.state !== 'idle';
  const check = canManage ? (
    <fetcher.Form method="post">
      <input type="hidden" name="intent" value="reconcile" />
      <input type="hidden" name="locationId" value={locationId} />
      <Button type="submit" variant="outline" size="sm" disabled={busy}>
        {busy ? 'Checking…' : 'Check now'}
      </Button>
    </fetcher.Form>
  ) : null;

  if (reconciliation && !reconciliation.ok)
    return (
      <div
        role="alert"
        className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-danger bg-danger-soft p-2"
      >
        <div className="flex gap-1.5">
          <AlertTriangle className="mt-0.5 size-2.5 shrink-0 text-danger" aria-hidden />
          <div className="grid gap-0.5">
            <strong className="text-body-lg">{headline(reconciliation.problems)}</strong>
            <p className="text-body text-muted-foreground">
              Found {ago(reconciliation.checkedAt)}
              {reconciliation.byName ? ` by ${reconciliation.byName}` : ' by the hourly check'}.
              Nothing has been changed; tell support before posting more counts.
            </p>
            <ul className="list-disc pl-2 text-body-sm text-muted-foreground">
              {reconciliation.problems.slice(0, 5).map((p, i) => (
                <li key={i}>{p.detail}</li>
              ))}
            </ul>
          </div>
        </div>
        {check}
      </div>
    );
  if (quiet) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-body text-muted-foreground">
      {reconciliation ? (
        <>
          <Check className="size-2 text-success" aria-hidden />
          <span>Stock and sales match the books · checked {ago(reconciliation.checkedAt)}</span>
        </>
      ) : (
        <span>Stock has not been checked against the books yet.</span>
      )}
      {check}
    </div>
  );
}
