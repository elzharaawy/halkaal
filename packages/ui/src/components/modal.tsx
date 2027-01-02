import { X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import * as React from 'react';
import { cn } from '../lib/cn';

export const Modal = Dialog.Root;
export const ModalTrigger = Dialog.Trigger;
export const ModalClose = Dialog.Close;

/** Scrim behind modals and sheets (design: rgba(15,23,42,0.45)). */
export const overlayClass = 'fixed inset-0 z-50 bg-scrim';

/**
 * Where dialogs open: the page, or the one part of it that is shown in full screen, as the browser shows nothing outside
 * that part.
 */
export const ModalContainer = React.createContext<HTMLElement | null>(null);

export interface ModalContentProps extends Omit<
  React.ComponentPropsWithoutRef<typeof Dialog.Content>,
  'title'
> {
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Hide the visible title (it stays available to screen readers). */
  hideTitle?: boolean;
}

/** Centred dialog. A title is required for accessibility. */
export const ModalContent = React.forwardRef<
  React.ComponentRef<typeof Dialog.Content>,
  ModalContentProps
>(({ className, children, title, description, hideTitle = false, ...props }, ref) => (
  <Dialog.Portal container={React.useContext(ModalContainer)}>
    <Dialog.Overlay className={overlayClass} />
    <Dialog.Content
      ref={ref}
      {...(description ? {} : { 'aria-describedby': undefined })}
      className={cn(
        'fixed left-1/2 top-1/2 z-50 grid max-h-[calc(100dvh-32px)] w-[calc(100%-32px)] max-w-64 -translate-x-1/2 -translate-y-1/2 gap-2 overflow-auto rounded-xl border bg-surface p-3 text-foreground shadow-modal',
        'focus:outline-none',
        className,
      )}
      {...props}
    >
      <div
        className={cn(
          '-mx-3 -mt-3 flex flex-col gap-0.5 border-b px-3 pb-2 pt-3 pr-8',
          hideTitle && 'sr-only',
        )}
      >
        <Dialog.Title className="text-title font-semibold">{title}</Dialog.Title>
        {description ? (
          <Dialog.Description className="text-body text-muted-foreground">
            {description}
          </Dialog.Description>
        ) : null}
      </div>
      {children}
      <Dialog.Close
        className="absolute right-2.5 top-2.5 flex size-4.5 items-center justify-center rounded-md border bg-surface text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        aria-label="Close"
      >
        <X className="size-2" aria-hidden />
      </Dialog.Close>
    </Dialog.Content>
  </Dialog.Portal>
));
ModalContent.displayName = 'ModalContent';

export function ModalFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn('-mx-3 -mb-3 mt-1 flex justify-end gap-1 border-t px-3 py-2', className)}
      {...props}
    />
  );
}
