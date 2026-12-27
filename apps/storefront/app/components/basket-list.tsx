import { formatMinor, type PublicMenu, type TableQuote } from '@tably/domain';
import { Button } from '@tably/ui';
import { Minus, Plus } from 'lucide-react';
import { estimateLine, setQuantity, type BasketLine } from '../lib/basket';

interface Props {
  menu: PublicMenu;
  lines: readonly BasketLine[];
  /** The server's prices for exactly these lines; until they are in, an estimate from the menu is shown. */
  priced: TableQuote | undefined;
}

/** What is in the basket, each line with its price, what is wrong with it, and one more / one fewer. */
export function BasketList({
  menu,
  lines,
  priced,
  update,
}: Props & { update: (change: (lines: BasketLine[]) => BasketLine[]) => void }) {
  const problemAt = new Map(priced?.problems.map((p) => [p.index, p.message]));
  return (
    <ul className="grid gap-1" aria-label="Basket">
      {lines.map((l, i) => {
        const item = menu.categories.flatMap((c) => c.items).find((x) => x.id === l.menuItemId);
        const line = priced?.lines.find((x) => x.index === i);
        const amount = line?.netMinor ?? estimateLine(menu, l);
        const options = line?.modifiers.map((m) => m.name) ?? [];
        return (
          <li key={i} className="grid gap-0.5" data-testid="basket-line">
            <div className="flex items-start justify-between gap-1">
              <span>
                {l.quantity} × {line?.name ?? item?.name ?? 'Item no longer on the menu'}
              </span>
              <span className="tabular-nums">{amount === null ? '–' : formatMinor(amount)}</span>
            </div>
            {options.length > 0 || l.note ? (
              <span className="text-body-sm text-muted-foreground">
                {[...options, l.note ? `“${l.note}”` : null].filter(Boolean).join(' · ')}
              </span>
            ) : null}
            {problemAt.has(i) ? (
              <span role="alert" className="text-body-sm text-danger">
                {problemAt.get(i)}
              </span>
            ) : null}
            <div className="flex items-center gap-0.5">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`One fewer ${item?.name ?? 'item'}`}
                onClick={() => update((now) => setQuantity(now, i, l.quantity - 1))}
              >
                <Minus aria-hidden />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`One more ${item?.name ?? 'item'}`}
                onClick={() => update((now) => setQuantity(now, i, l.quantity + 1))}
              >
                <Plus aria-hidden />
              </Button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function BasketTotals({ menu, lines, priced }: Props) {
  const estimate = lines.reduce((s, l) => s + (estimateLine(menu, l) ?? 0), 0);
  return (
    <dl className="grid grid-cols-[1fr_auto] gap-x-1 gap-y-0.5 border-t border-border pt-1.5">
      <dt className="text-muted-foreground">Subtotal</dt>
      <dd className="text-right tabular-nums" data-testid="subtotal">
        {formatMinor(priced?.subtotalMinor ?? estimate)}
      </dd>
      <dt className="text-muted-foreground">Tax</dt>
      <dd className="text-right tabular-nums" data-testid="tax">
        {priced ? formatMinor(priced.taxMinor) : '–'}
      </dd>
      <dt className="font-semibold">Total</dt>
      <dd className="text-right font-semibold tabular-nums" data-testid="total">
        {priced ? formatMinor(priced.totalMinor) : '–'}
      </dd>
    </dl>
  );
}
