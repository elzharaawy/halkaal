import { Tooltip as RadixTooltip } from 'radix-ui';
import * as React from 'react';
import { cn } from '../lib/cn';

/**
 * A short name beside an icon button, on hover and on focus. The button still needs its own `aria-label`: nothing may be
 * said only here, as a touch screen never shows it.
 */
export function Tooltip({
  label,
  side = 'bottom',
  children,
  className,
}: {
  label: React.ReactNode;
  side?: 'top' | 'right' | 'bottom' | 'left';
  /** The one element it belongs to. */
  children: React.ReactElement;
  className?: string;
}) {
  return (
    <RadixTooltip.Provider delayDuration={200} disableHoverableContent>
      <RadixTooltip.Root>
        <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
        <RadixTooltip.Portal>
          <RadixTooltip.Content
            side={side}
            sideOffset={6}
            collisionPadding={8}
            className={cn(
              'pointer-events-none z-50 rounded-sm bg-foreground px-1 py-0.5 text-caption font-medium text-background print:hidden',
              className,
            )}
          >
            {label}
          </RadixTooltip.Content>
        </RadixTooltip.Portal>
      </RadixTooltip.Root>
    </RadixTooltip.Provider>
  );
}
