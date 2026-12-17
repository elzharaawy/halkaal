import { X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import * as React from 'react';
import { cn } from '../lib/cn';

export const Modal = Dialog.Root;
export const ModalTrigger = Dialog.Trigger;
export const ModalClose = Dialog.Close;

export const overlayClass = 'fixed inset-0 z-50 bg-black/50';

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
  <Dialog.Portal>
    <Dialog.Overlay className={overlayClass} />
    <Dialog.Content
      ref={ref}
      {...(description ? {} : { 'aria-describedby': undefined })}
      className={cn(
        'fixed left-1/2 top-1/2 z-50 grid w-[calc(100%-32px)] max-w-64 -translate-x-1/2 -translate-y-1/2 gap-2 rounded-lg border bg-background p-3 shadow-xl',
        'focus:outline-none',
        className,
      )}
      {...props}
    >
      <div className={cn('flex flex-col gap-0.5 pr-4', hideTitle && 'sr-only')}>
        <Dialog.Title className="text-lg font-semibold">{title}</Dialog.Title>
        {description ? (
          <Dialog.Description className="text-sm text-muted-foreground">
            {description}
          </Dialog.Description>
        ) : null}
      </div>
      {children}
      <Dialog.Close
        className="absolute right-2 top-2 rounded-sm p-0.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label="Close"
      >
        <X className="size-2" aria-hidden />
      </Dialog.Close>
    </Dialog.Content>
  </Dialog.Portal>
));
ModalContent.displayName = 'ModalContent';

export function ModalFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('flex justify-end gap-1 pt-1', className)} {...props} />;
}
