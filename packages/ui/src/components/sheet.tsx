import { cva, type VariantProps } from 'class-variance-authority';
import { X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import * as React from 'react';
import { cn } from '../lib/cn';
import { overlayClass } from './modal';

export const Sheet = Dialog.Root;
export const SheetTrigger = Dialog.Trigger;
export const SheetClose = Dialog.Close;

const sheetVariants = cva(
  'fixed z-50 flex flex-col gap-2 bg-surface p-3 text-foreground shadow-modal focus:outline-none',
  {
    variants: {
      side: {
        right: 'inset-y-0 right-0 h-full w-[min(100%,420px)] border-l',
        left: 'inset-y-0 left-0 h-full w-[min(100%,420px)] border-r',
        bottom: 'inset-x-0 bottom-0 max-h-[85dvh] rounded-t-xl border-t',
        top: 'inset-x-0 top-0 max-h-[85dvh] rounded-b-xl border-b',
      },
    },
    defaultVariants: { side: 'right' },
  },
);

export interface SheetContentProps
  extends
    Omit<React.ComponentPropsWithoutRef<typeof Dialog.Content>, 'title'>,
    VariantProps<typeof sheetVariants> {
  title: React.ReactNode;
  description?: React.ReactNode;
}

/** Panel that slides in from an edge: order details, filters, quick edits. */
export const SheetContent = React.forwardRef<
  React.ComponentRef<typeof Dialog.Content>,
  SheetContentProps
>(({ className, children, side, title, description, ...props }, ref) => (
  <Dialog.Portal>
    <Dialog.Overlay className={overlayClass} />
    <Dialog.Content
      ref={ref}
      {...(description ? {} : { 'aria-describedby': undefined })}
      className={cn(sheetVariants({ side }), className)}
      {...props}
    >
      <div className="flex flex-col gap-0.5 pr-4">
        <Dialog.Title className="text-title-sm font-semibold">{title}</Dialog.Title>
        {description ? (
          <Dialog.Description className="text-body text-muted-foreground">
            {description}
          </Dialog.Description>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">{children}</div>
      <Dialog.Close
        className="absolute right-2 top-2 flex size-4.5 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        aria-label="Close"
      >
        <X className="size-2" aria-hidden />
      </Dialog.Close>
    </Dialog.Content>
  </Dialog.Portal>
));
SheetContent.displayName = 'SheetContent';
