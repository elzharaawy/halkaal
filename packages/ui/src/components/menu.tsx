import { DropdownMenu } from 'radix-ui';
import * as React from 'react';
import { cn } from '../lib/cn';

export const Menu = DropdownMenu.Root;
export const MenuTrigger = DropdownMenu.Trigger;

/** A small list of actions under a button (design: the Export menu on `Reports – Sales summary`). */
export const MenuContent = React.forwardRef<
  React.ComponentRef<typeof DropdownMenu.Content>,
  React.ComponentPropsWithoutRef<typeof DropdownMenu.Content>
>(({ className, align = 'end', sideOffset = 4, ...props }, ref) => (
  <DropdownMenu.Portal>
    <DropdownMenu.Content
      ref={ref}
      align={align}
      sideOffset={sideOffset}
      className={cn(
        'z-50 min-w-24 rounded-lg border bg-surface p-0.5 text-foreground shadow-modal focus:outline-none',
        className,
      )}
      {...props}
    />
  </DropdownMenu.Portal>
));
MenuContent.displayName = 'MenuContent';

/** One action; `asChild` for a link. */
export const MenuItem = React.forwardRef<
  React.ComponentRef<typeof DropdownMenu.Item>,
  React.ComponentPropsWithoutRef<typeof DropdownMenu.Item>
>(({ className, ...props }, ref) => (
  <DropdownMenu.Item
    ref={ref}
    className={cn(
      'flex h-4.5 cursor-pointer select-none items-center gap-1 rounded-md px-1.5 text-body outline-none data-[highlighted]:bg-muted [&_svg]:size-2 [&_svg]:shrink-0 [&_svg]:text-muted-foreground',
      className,
    )}
    {...props}
  />
));
MenuItem.displayName = 'MenuItem';

/** Who or what the actions below are about. */
export const MenuLabel = React.forwardRef<
  React.ComponentRef<typeof DropdownMenu.Label>,
  React.ComponentPropsWithoutRef<typeof DropdownMenu.Label>
>(({ className, ...props }, ref) => (
  <DropdownMenu.Label
    ref={ref}
    className={cn('px-1.5 py-1 text-body leading-tight', className)}
    {...props}
  />
));
MenuLabel.displayName = 'MenuLabel';

export function MenuSeparator() {
  return <DropdownMenu.Separator className="-mx-0.5 my-0.5 h-px bg-border" />;
}
