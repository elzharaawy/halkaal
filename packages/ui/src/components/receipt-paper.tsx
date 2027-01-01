import {
  formatMinor,
  formatRate,
  METHOD_LABEL,
  orderPlace,
  secondLine,
  settledLine,
  typedPhoneLabel,
  unpaidMark,
  type Payment,
  type Receipt,
} from '@tably/domain';
import type { ReactNode } from 'react';
import { cn } from '../lib/cn';

const row = (left: ReactNode, right: ReactNode, className?: string) => (
  <div className={cn('flex justify-between gap-2 tabular-nums', className)}>
    <span>{left}</span>
    <span>{right}</span>
  </div>
);

const methodOf = (p: Payment) =>
  p.method === 'account' && p.customerName
    ? `${METHOD_LABEL.account}, ${p.customerName}`
    : METHOD_LABEL[p.method];

/**
 * A customer's receipt as it looks on paper: the terminal's receipt screen, and the preview in Settings > Receipts.
 * Before it is paid it is the bill: marked NOT PAID, with what is due.
 */
export function ReceiptPaper({
  receipt,
  logoUrl,
  label,
}: {
  receipt: Receipt;
  /** Null: no logo, or it is not here yet. */
  logoUrl: string | null;
  label?: string;
}) {
  const muted = 'text-body text-muted-foreground';
  const unpaid = unpaidMark(receipt);
  /** Put on an account: the guest signs, the venue keeps it. */
  const onAccount = receipt.payments.find((p) => p.method === 'account' && p.kind === 'payment');
  const settled = settledLine(receipt);
  const when = new Date(receipt.closedAt ?? receipt.openedAt).toLocaleString('en-US', {
    timeZone: receipt.timezone,
    dateStyle: 'medium',
    timeStyle: 'short',
    hourCycle: 'h23',
  });
  return (
    <article
      aria-label={label ?? (unpaid ? 'Bill' : 'Receipt')}
      className="flex w-full max-w-50 flex-col gap-1.5 rounded-lg border bg-surface p-3 text-body-lg print:max-w-none print:border-0 print:p-0"
    >
      <header className="text-center">
        {logoUrl ? (
          <img src={logoUrl} alt="" className="mx-auto mb-1 max-h-10 max-w-[60%] object-contain" />
        ) : null}
        <h2 className="text-title font-bold">{receipt.businessName}</h2>
        {receipt.legalName && receipt.legalName !== receipt.businessName ? (
          <div className={muted}>{receipt.legalName}</div>
        ) : null}
        <div className={muted}>{receipt.locationName}</div>
        {receipt.address.map((a) => (
          <div key={a} className={muted}>
            {a}
          </div>
        ))}
        {receipt.taxNumber ? <div className={muted}>Tax ID {receipt.taxNumber}</div> : null}
        {unpaid ? <div className="mt-1 text-title font-bold">{unpaid}</div> : null}
        {receipt.copy ? <div className="mt-1 text-title font-bold">COPY</div> : null}
      </header>
      <div className={cn('border-t border-dashed pt-1', muted)}>
        <div>
          Order #{receipt.orderNumber}
          {` · ${orderPlace({ type: receipt.orderType, tableName: receipt.tableName })}`}
        </div>
        <div>{when}</div>
        {receipt.serverName ? <div>Served by {receipt.serverName}</div> : null}
      </div>
      {receipt.delivery ? (
        <div className="border-t border-dashed pt-1">
          <div className="font-semibold">Deliver to {receipt.delivery.name}</div>
          <div>{typedPhoneLabel(receipt.delivery.phone)}</div>
          <div className="break-words whitespace-pre-line">{receipt.delivery.address}</div>
        </div>
      ) : null}
      <div className="grid gap-0.5 border-t border-dashed pt-1">
        {receipt.lines.map((l, i) => (
          <div key={i}>
            {row(`${l.quantity} × ${l.name}`, formatMinor(l.netMinor))}
            {l.modifiers.length ? (
              <div className={cn('pl-2', muted)}>{l.modifiers.join(', ')}</div>
            ) : null}
            {l.complimentary > 0 ? (
              <div className={cn('pl-2', muted)}>
                {l.complimentary === l.quantity
                  ? 'Complimentary'
                  : `${l.complimentary} complimentary`}
              </div>
            ) : null}
          </div>
        ))}
      </div>
      <div className="grid gap-0.5 border-t border-dashed pt-1">
        {row('Subtotal', formatMinor(receipt.subtotalMinor))}
        {receipt.discounts?.map((d, i) => (
          <div key={i}>{row(d.label, `−${formatMinor(d.amountMinor)}`)}</div>
        ))}
        {receipt.taxes.map((t) => (
          <div key={t.ratePpm}>{row(`Tax ${formatRate(t.ratePpm)}`, formatMinor(t.taxMinor))}</div>
        ))}
        {row('Total', formatMinor(receipt.totalMinor), 'text-title font-bold')}
        {receipt.second ? (
          <div className="text-right tabular-nums">{secondLine(receipt.second)}</div>
        ) : null}
      </div>
      <div className="grid gap-0.5 border-t border-dashed pt-1">
        {receipt.payments.map((p) =>
          p.kind === 'refund' ? (
            <div key={p.id}>
              {row(
                ['Refund', methodOf(p), p.reference ? `approval ${p.reference}` : null]
                  .filter(Boolean)
                  .join(' · '),
                `−${formatMinor(p.amountMinor + p.tipMinor)}`,
                'text-danger',
              )}
              <div className={muted}>
                {p.reason}
                {p.approvedByName ? ` · approved by ${p.approvedByName}` : ''}
              </div>
            </div>
          ) : (
            <div key={p.id}>
              {row(
                [methodOf(p), p.label, p.reference ? `approval ${p.reference}` : null]
                  .filter(Boolean)
                  .join(' · '),
                formatMinor(
                  p.method === 'cash'
                    ? (p.tenderedMinor ?? p.amountMinor)
                    : p.amountMinor + p.tipMinor,
                ),
              )}
              {p.tipMinor > 0 ? row('Tip', formatMinor(p.tipMinor), 'text-muted-foreground') : null}
              {p.method === 'cash' && p.changeMinor > 0
                ? row('Change', formatMinor(p.changeMinor), 'text-muted-foreground')
                : null}
            </div>
          ),
        )}
        {receipt.balanceMinor > 0
          ? row(
              'Balance due',
              formatMinor(receipt.balanceMinor),
              unpaid ? 'text-title font-bold' : 'font-semibold',
            )
          : row(settled.label, formatMinor(settled.amountMinor), 'font-semibold')}
        {receipt.tipsMinor > 0 ? (
          <>
            {row('Tips', formatMinor(receipt.tipsMinor))}
            {row(
              'Total with tips',
              formatMinor(receipt.paidMinor + receipt.tipsMinor),
              'font-semibold',
            )}
          </>
        ) : null}
        {receipt.refundedMinor > 0
          ? row(
              'Refunded',
              `−${formatMinor(receipt.refundedMinor + receipt.refundedTipsMinor)}`,
              'font-semibold text-danger',
            )
          : null}
      </div>
      {onAccount ? (
        <div className={cn('mt-4 border-t border-foreground pt-0.5', muted)}>
          Signed{onAccount.customerName ? `: ${onAccount.customerName}` : ''}
        </div>
      ) : null}
      <footer className={cn('whitespace-pre-line border-t border-dashed pt-1 text-center', muted)}>
        {receipt.footer}
      </footer>
    </article>
  );
}
