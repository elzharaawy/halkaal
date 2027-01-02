import { formatMinor, MAX_LINE_NOTE, MAX_LINE_QUANTITY, type PublicMenu } from '@tably/domain';
import { Button, ModalContent, ModalFooter } from '@tably/ui';
import { Minus, Plus } from 'lucide-react';
import { useState } from 'react';
import { choicesFit, type BasketLine } from '../lib/basket';

type Item = PublicMenu['categories'][number]['items'][number];

/** Choose options, how many and a note, then add to the basket (design `store-menu`, item dialog). */
export function ItemDialog({
  item,
  photoUrl,
  onAdd,
}: {
  item: Item;
  photoUrl: string | null;
  /** Null: the menu only (a table's QR code), nothing to add to. */
  onAdd: ((line: BasketLine) => void) | null;
}) {
  const [chosen, setChosen] = useState<string[]>(() =>
    // A required single choice starts on its first option.
    item.modifierGroups.flatMap((g) =>
      g.minSelect === 1 && g.maxSelect === 1 && g.options[0] ? [g.options[0].id] : [],
    ),
  );
  const [quantity, setQuantity] = useState(1);
  const [note, setNote] = useState('');
  const options = item.modifierGroups.flatMap((g) => g.options);
  const unit =
    item.priceMinor +
    chosen.reduce((s, id) => s + (options.find((o) => o.id === id)?.priceDeltaMinor ?? 0), 0);
  const fits = choicesFit(item.modifierGroups, chosen);

  const toggle = (group: Item['modifierGroups'][number], optionId: string) =>
    setChosen((now) => {
      const inGroup = new Set(group.options.map((o) => o.id));
      if (group.maxSelect === 1) return [...now.filter((id) => !inGroup.has(id)), optionId];
      if (now.includes(optionId)) return now.filter((id) => id !== optionId);
      return now.filter((id) => inGroup.has(id)).length >= group.maxSelect
        ? now
        : [...now, optionId];
    });

  return (
    <ModalContent title={item.name} description={item.description ?? undefined}>
      <div className="grid gap-2">
        {photoUrl ? (
          <img
            src={photoUrl}
            alt=""
            className="aspect-[3/2] w-full rounded-lg bg-muted object-cover"
          />
        ) : null}
        {item.modifierGroups.map((g) => (
          <fieldset key={g.id} className="grid gap-0.5">
            <legend className="mb-0.5 font-medium">
              {g.name}{' '}
              <span className="text-body-sm font-normal text-muted-foreground">
                {g.minSelect === 0
                  ? `optional${g.maxSelect > 1 ? `, up to ${g.maxSelect}` : ''}`
                  : g.minSelect === g.maxSelect
                    ? `choose ${g.minSelect}`
                    : `choose ${g.minSelect} to ${g.maxSelect}`}
              </span>
            </legend>
            {g.options.map((o) => (
              <label key={o.id} className="flex items-center gap-1 text-body">
                {onAdd ? (
                  <input
                    type={g.maxSelect === 1 ? 'radio' : 'checkbox'}
                    name={g.id}
                    checked={chosen.includes(o.id)}
                    onChange={() => toggle(g, o.id)}
                    className="size-2 accent-primary"
                  />
                ) : null}
                <span className="flex-1">{o.name}</span>
                {o.priceDeltaMinor ? (
                  <span className="tabular-nums text-muted-foreground">
                    {o.priceDeltaMinor > 0 ? '+' : ''}
                    {formatMinor(o.priceDeltaMinor)}
                  </span>
                ) : null}
              </label>
            ))}
          </fieldset>
        ))}
        {onAdd ? (
          <>
            <label className="grid gap-0.5 text-body">
              <span className="font-medium">Note for the kitchen (optional)</span>
              <input
                value={note}
                maxLength={MAX_LINE_NOTE}
                onChange={(e) => setNote(e.target.value)}
                className="h-5 rounded-md border border-border bg-surface px-1.5"
              />
            </label>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label="One fewer"
                disabled={quantity <= 1}
                onClick={() => setQuantity((q) => q - 1)}
              >
                <Minus aria-hidden />
              </Button>
              <span className="w-4 text-center tabular-nums" aria-label="Quantity">
                {quantity}
              </span>
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label="One more"
                disabled={quantity >= MAX_LINE_QUANTITY}
                onClick={() => setQuantity((q) => q + 1)}
              >
                <Plus aria-hidden />
              </Button>
            </div>
          </>
        ) : (
          <p className="text-muted-foreground">To order, ask your server.</p>
        )}
      </div>
      {onAdd ? (
        <ModalFooter>
          <Button
            type="button"
            disabled={!fits}
            onClick={() =>
              onAdd({
                menuItemId: item.id,
                quantity,
                modifierOptionIds: chosen,
                note: note.trim() || null,
              })
            }
          >
            Add to order · {formatMinor(unit * quantity)}
          </Button>
        </ModalFooter>
      ) : null}
    </ModalContent>
  );
}
