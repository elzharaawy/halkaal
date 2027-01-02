import {
  Button,
  cn,
  Modal,
  ModalClose,
  ModalContent,
  ModalFooter,
  ModalTrigger,
  TabNav,
  tabNavItemActiveClass,
  tabNavItemClass,
} from '@tably/ui';
import type { ReactNode } from 'react';
import { Link, useFetcher } from 'react-router';
import { day } from '../lib/reports';
import { FormError, TextField, useDialogState, type ActionResult } from './bits';

/** The bookkeeper's tabs (designs `bank-payouts`, `sales-tax`, `tips-payout`, `month-end`). */
export const MONEY_TABS = [
  { label: 'Bank & payouts', to: '/finance/bank' },
  { label: 'Match statement', to: '/finance/bank/match' },
  { label: 'Sales tax', to: '/finance/sales-tax' },
  { label: 'Tips', to: '/finance/tips' },
  { label: 'Month end', to: '/finance/close' },
] as const;

export function MoneyTabs({ tab }: { tab: (typeof MONEY_TABS)[number]['label'] }) {
  return (
    <TabNav label="Bank, tax and tips">
      {MONEY_TABS.map((t) => (
        <Link
          key={t.label}
          to={t.to}
          aria-current={t.label === tab ? 'page' : undefined}
          className={cn(tabNavItemClass, t.label === tab && tabNavItemActiveClass)}
        >
          {t.label}
        </Link>
      ))}
    </TabNav>
  );
}

/** What a form is about to post, in words. */
export function PostsNote({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-md bg-info-soft px-1.5 py-1 text-body text-foreground">{children}</p>
  );
}

export function DialogButtons({
  busy,
  disabled,
  children,
}: {
  busy: boolean;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <ModalFooter>
      <ModalClose asChild>
        <Button type="button" variant="outline">
          Cancel
        </Button>
      </ModalClose>
      <Button type="submit" disabled={busy || disabled}>
        {children}
      </Button>
    </ModalFooter>
  );
}

/** Undo a record typed by mistake: says what happens and asks why. Posts `intent=undo` with the record's path. */
export function UndoDialog({
  path,
  what,
  outline = false,
}: {
  path: string;
  what: string;
  /** At the top of the record's own page, instead of in a row. */
  outline?: boolean;
}) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button
          size={outline ? 'md' : 'sm'}
          variant={outline ? 'outline' : 'ghost'}
          aria-label={`Undo ${what}`}
        >
          {outline ? 'Undo…' : 'Undo'}
        </Button>
      </ModalTrigger>
      <ModalContent
        title={`Undo ${what}`}
        description="The books get the opposite entry today. The record stays here, marked undone, with your name and reason."
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="undo" />
          <input type="hidden" name="path" value={path} />
          <TextField id={`undo-${path}`} name="reason" label="Reason" maxLength={200} required />
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <DialogButtons busy={fetcher.state !== 'idle'}>Undo</DialogButtons>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

type Undone = { byName: string; reason: string } | null;

/** The last cell of a record's row: Undo, or who undid it and why. */
export function UndoCell({
  undone,
  path,
  what,
  canManage,
}: {
  undone: Undone;
  path: string;
  what: string;
  canManage: boolean;
}) {
  if (undone)
    return (
      <span className="text-body-sm text-muted-foreground">
        Undone by {undone.byName}: {undone.reason}
      </span>
    );
  return canManage ? <UndoDialog path={path} what={what} /> : null;
}

/** A row of an undone record reads as struck out. */
export const undoneClass = (undone: Undone) =>
  undone
    ? '[&>td:not(:last-child)]:text-muted-foreground [&>td:not(:last-child)]:line-through'
    : '';

/** "Dec 18 – Dec 19", or one day. */
export const span = (from: string, to: string) =>
  from === to ? day(from) : `${day(from)} – ${day(to)}`;
