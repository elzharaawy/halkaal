import type { StockCategoryRow } from '@tably/domain';
import {
  Button,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  Modal,
  ModalClose,
  ModalContent,
  ModalFooter,
  ModalTrigger,
} from '@tably/ui';
import {
  Archive,
  ArrowRight,
  Ellipsis,
  Pencil,
  Plus,
  RotateCcw,
  TriangleAlert,
} from 'lucide-react';
import { useState } from 'react';
import { useFetcher } from 'react-router';
import { formatMoney } from '../lib/money';
import { Field, FormError, TextField, useDialogState, type ActionResult } from './bits';
import { selectClass } from './po-form';

/* Everything here posts to `/inventory/categories`. */

const itemsText = (n: number) => `${n} ${n === 1 ? 'item' : 'items'}`;
const errorOf = (r: ActionResult | undefined) => (r && !r.ok ? r.error : null);

function Footer({ busy, children }: { busy: boolean; children: string }) {
  return (
    <ModalFooter>
      <ModalClose asChild>
        <Button type="button" variant="outline">
          Cancel
        </Button>
      </ModalClose>
      <Button type="submit" disabled={busy}>
        {busy ? 'Saving…' : children}
      </Button>
    </ModalFooter>
  );
}

export function NewCategory({ businessId }: { businessId: string }) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button>
          <Plus aria-hidden /> New category
        </Button>
      </ModalTrigger>
      <ModalContent title="New category">
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="add" />
          <input type="hidden" name="businessId" value={businessId} />
          <TextField id="category-name" name="name" label="Name" maxLength={40} required />
          <FormError message={errorOf(fetcher.data)} />
          <Footer busy={fetcher.state !== 'idle'}>Add category</Footer>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

function Rename({ category: c, onDone }: { category: StockCategoryRow; onDone: () => void }) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogStateFrom(fetcher.data, onDone);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalContent title={`Rename ${c.name}`}>
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="rename" />
          <input type="hidden" name="id" value={c.id} />
          <TextField
            id="category-rename"
            name="name"
            label="Name"
            maxLength={40}
            defaultValue={c.name}
            required
          />
          <FormError message={errorOf(fetcher.data)} />
          <p className="text-body-sm text-muted-foreground">
            {c.items > 0
              ? `All ${itemsText(c.items)} follow, in past reports too.`
              : 'Past reports show the new name too.'}
          </p>
          <Footer busy={fetcher.state !== 'idle'}>Save</Footer>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

/** Moves the items in use, and with `archive` puts the category away in the same step. */
function MoveItems({
  category: c,
  others,
  archive,
  onDone,
}: {
  category: StockCategoryRow;
  others: readonly StockCategoryRow[];
  archive: boolean;
  onDone: () => void;
}) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogStateFrom(fetcher.data, onDone);
  const [to, setTo] = useState(others[0]?.id ?? '');
  const target = others.find((o) => o.id === to);
  const has = c.items > 0;
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalContent title={archive ? `Archive ${c.name}` : `Move the items of ${c.name}`}>
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value={archive ? 'archive' : 'move'} />
          <input type="hidden" name="id" value={c.id} />
          {archive && has ? (
            <p className="flex gap-1 rounded-md bg-warning-soft p-1.5 text-body text-foreground">
              <TriangleAlert className="mt-0.5 size-2 shrink-0 text-warning" aria-hidden />
              <span>
                <b>
                  {itemsText(c.items)} {c.items === 1 ? 'is' : 'are'} in this category.
                </b>{' '}
                Move them first; then it can be archived.
              </span>
            </p>
          ) : null}
          {has ? (
            <>
              <input type="hidden" name="moves" value="yes" />
              <Field label={`Move the ${itemsText(c.items)} to`} htmlFor="category-to">
                <select
                  id="category-to"
                  name="toCategoryId"
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                  className={selectClass}
                >
                  {others.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                  <option value="">No category</option>
                </select>
              </Field>
              <dl className="grid gap-1 text-body">
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Value moved</dt>
                  <dd className="tabular-nums">{formatMoney(c.activeValueMinor)}</dd>
                </div>
                {target ? (
                  <div className="flex justify-between">
                    <dt className="text-muted-foreground">{target.name} after this</dt>
                    <dd className="tabular-nums">
                      {itemsText(target.items + c.items)} ·{' '}
                      {formatMoney(target.valueMinor + c.activeValueMinor)}
                    </dd>
                  </div>
                ) : null}
              </dl>
            </>
          ) : (
            <p className="text-body text-muted-foreground">
              No item in use is in it. It can be restored later.
            </p>
          )}
          <p className="text-body-sm text-muted-foreground">
            No stock moves and nothing is posted.
            {has ? ' This is also how two categories become one.' : ''}
          </p>
          <FormError message={errorOf(fetcher.data)} />
          <Footer busy={fetcher.state !== 'idle'}>
            {archive ? (has ? 'Move items and archive' : 'Archive') : 'Move items'}
          </Footer>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

/** A dialog that is there because it is open: closing it, or saving, takes it away. */
function useDialogStateFrom(result: ActionResult | undefined, onDone: () => void) {
  const [seen, setSeen] = useState(result);
  const [open, setOpen] = useState(true);
  if (result !== seen) {
    setSeen(result);
    if (result?.ok) setOpen(false);
  }
  return [
    open,
    (next: boolean) => {
      setOpen(next);
      if (!next) onDone();
    },
  ] as const;
}

export function CategoryMenu({
  category: c,
  others,
}: {
  category: StockCategoryRow;
  others: readonly StockCategoryRow[];
}) {
  const fetcher = useFetcher<ActionResult>();
  const [dialog, setDialog] = useState<'rename' | 'move' | 'archive' | null>(null);
  // A key per opening: a dialog opened again starts from what is there now.
  const [opened, setOpened] = useState(0);
  const show = (which: typeof dialog) => {
    setOpened((n) => n + 1);
    setDialog(which);
  };
  const close = () => setDialog(null);
  return (
    <>
      <Menu>
        <MenuTrigger asChild>
          <Button variant="ghost" size="sm" aria-label={`Change ${c.name}`}>
            <Ellipsis aria-hidden />
          </Button>
        </MenuTrigger>
        <MenuContent>
          <MenuItem onSelect={() => show('rename')}>
            <Pencil aria-hidden /> Rename
          </MenuItem>
          {c.items > 0 ? (
            <MenuItem onSelect={() => show('move')}>
              <ArrowRight aria-hidden /> Move its items
            </MenuItem>
          ) : null}
          {c.isActive ? (
            <MenuItem onSelect={() => show('archive')}>
              <Archive aria-hidden /> Archive
            </MenuItem>
          ) : (
            <MenuItem
              onSelect={() =>
                void fetcher.submit({ intent: 'restore', id: c.id }, { method: 'post' })
              }
            >
              <RotateCcw aria-hidden /> Restore
            </MenuItem>
          )}
        </MenuContent>
      </Menu>
      {dialog === 'rename' ? <Rename key={opened} category={c} onDone={close} /> : null}
      {dialog === 'move' || dialog === 'archive' ? (
        <MoveItems
          key={opened}
          category={c}
          others={others}
          archive={dialog === 'archive'}
          onDone={close}
        />
      ) : null}
    </>
  );
}
