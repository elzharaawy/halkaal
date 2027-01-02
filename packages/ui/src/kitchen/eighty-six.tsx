import type { KitchenItem } from '@tably/domain';
import { useEffect, useMemo, useState } from 'react';
import { Modal, ModalContent } from '../components/modal';
import { cn } from '../lib/cn';

/** What this location sells, and marking an item sold out or back on sale. */
export interface KitchenItems {
  load: () => Promise<KitchenItem[]>;
  save: (item: KitchenItem, isAvailable: boolean) => Promise<unknown>;
}

export function EightySixDialog({
  open,
  onOpenChange,
  items: server,
  says,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: KitchenItems;
  says: (error: unknown) => string | null;
}) {
  return (
    <Modal open={open} onOpenChange={onOpenChange}>
      <ModalContent
        title="86 an item"
        description="Mark an item as sold out. Terminals stop offering it straight away."
        className="max-w-90"
      >
        <Items server={server} says={says} />
      </ModalContent>
    </Modal>
  );
}

/** Read again each time the dialog opens. */
function Items({ server, says }: { server: KitchenItems; says: (e: unknown) => string | null }) {
  const [items, setItems] = useState<KitchenItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    server.load().then(
      (all) => live && setItems(all),
      (e: unknown) => live && setError(says(e) ?? 'Could not load items'),
    );
    return () => {
      live = false;
    };
  }, [server, says]);

  const groups = useMemo(() => {
    const map = new Map<string, KitchenItem[]>();
    for (const i of items ?? []) map.set(i.categoryName, [...(map.get(i.categoryName) ?? []), i]);
    return [...map.entries()];
  }, [items]);

  const toggle = async (item: KitchenItem) => {
    const isAvailable = !item.isAvailable;
    setSaving(item.id);
    setError(null);
    try {
      await server.save(item, isAvailable);
      setItems((all) => all?.map((i) => (i.id === item.id ? { ...i, isAvailable } : i)) ?? null);
    } catch (e) {
      setError(says(e) ?? 'Could not save');
    } finally {
      setSaving(null);
    }
  };

  return (
    <>
      {error ? (
        <p role="alert" className="text-body text-danger">
          {error}
        </p>
      ) : null}
      {items === null && !error ? (
        <p className="text-body text-muted-foreground">Loading…</p>
      ) : null}
      <div className="flex max-h-[60dvh] flex-col gap-2 overflow-auto">
        {groups.map(([category, list]) => (
          <section key={category} className="flex flex-col gap-1">
            <h3 className="text-caption font-semibold uppercase text-muted-foreground">
              {category}
            </h3>
            <div className="grid grid-cols-1 gap-1 min-[480px]:grid-cols-2 sm:grid-cols-3">
              {list.map((i) => (
                <button
                  key={i.id}
                  type="button"
                  aria-pressed={!i.isAvailable}
                  disabled={saving === i.id}
                  onClick={() => void toggle(i)}
                  className={cn(
                    'flex h-7 items-center justify-between gap-1 rounded-md border px-1.5 text-left text-body-lg font-semibold transition-colors disabled:opacity-60',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary',
                    i.isAvailable
                      ? 'border-border bg-surface hover:bg-muted'
                      : 'border-danger bg-danger-soft text-danger',
                  )}
                >
                  <span className="truncate">{i.name}</span>
                  {i.isAvailable ? null : <span className="text-body">86</span>}
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
    </>
  );
}
