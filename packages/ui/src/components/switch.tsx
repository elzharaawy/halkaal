import { Switch as SwitchPrimitive } from 'radix-ui';
import * as React from 'react';
import { cn } from '../lib/cn';

/** On or off, at once (design `Menus – Bulk edit`). Name it with `aria-label` or a label. */
export const Switch = React.forwardRef<
  React.ComponentRef<typeof SwitchPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof SwitchPrimitive.Root>
>(({ className, ...props }, ref) => (
  <SwitchPrimitive.Root
    ref={ref}
    className={cn(
      'inline-flex h-2.5 w-4.5 shrink-0 cursor-pointer items-center rounded-full bg-border p-[2px] transition-colors',
      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2',
      'disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-primary',
      className,
    )}
    {...props}
  >
    <SwitchPrimitive.Thumb className="block size-2 rounded-full bg-surface transition-transform data-[state=checked]:translate-x-2" />
  </SwitchPrimitive.Root>
));
Switch.displayName = 'Switch';
