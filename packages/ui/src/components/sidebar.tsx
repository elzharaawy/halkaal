import { Slot } from 'radix-ui';
import * as React from 'react';
import { cn } from '../lib/cn';

/** App navigation rail for HQ. Compose with SidebarHeader, SidebarNav, SidebarItem, SidebarFooter. */
export function Sidebar({ className, ...props }: React.HTMLAttributes<HTMLElement>) {
  return (
    <aside
      className={cn(
        'flex h-full w-32 shrink-0 flex-col border-r bg-surface text-foreground',
        className,
      )}
      {...props}
    />
  );
}

export function SidebarHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('flex h-8 items-center gap-1.5 px-2', className)} {...props} />;
}

export function SidebarNav({
  className,
  label = 'Main',
  ...props
}: React.HTMLAttributes<HTMLElement> & { label?: string }) {
  return (
    <nav
      aria-label={label}
      className={cn('flex flex-1 flex-col gap-0.5 overflow-y-auto px-2 py-1', className)}
      {...props}
    />
  );
}

export function SidebarSection({
  title,
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { title: string }) {
  return (
    <div className={cn('flex flex-col gap-0.5 pt-1', className)} {...props}>
      <div className="px-1.5 pb-0.5 text-caption font-semibold uppercase tracking-wide text-muted-foreground">
        {title}
      </div>
      {children}
    </div>
  );
}

export interface SidebarItemProps extends React.AnchorHTMLAttributes<HTMLAnchorElement> {
  icon?: React.ReactNode;
  active?: boolean;
  /** Render the child (e.g. a router <Link>) with item styles. */
  asChild?: boolean;
}

export const SidebarItem = React.forwardRef<HTMLAnchorElement, SidebarItemProps>(
  ({ className, icon, active = false, asChild = false, children, ...props }, ref) => {
    const Comp = asChild ? Slot.Root : 'a';
    return (
      <Comp
        ref={ref}
        aria-current={active ? 'page' : undefined}
        className={cn(
          'flex h-5 items-center gap-1.5 rounded-md px-1.5 text-body text-foreground transition-colors',
          'hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
          'aria-[current=page]:bg-primary-soft aria-[current=page]:font-medium aria-[current=page]:text-primary',
          '[&_svg]:size-2.5 [&_svg]:shrink-0 [&_svg]:text-muted-foreground aria-[current=page]:[&_svg]:text-primary',
          className,
        )}
        {...props}
      >
        {asChild ? (
          children
        ) : (
          <>
            {icon}
            <span className="truncate">{children}</span>
          </>
        )}
      </Comp>
    );
  },
);
SidebarItem.displayName = 'SidebarItem';

export function SidebarFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('flex flex-col gap-1 p-2', className)} {...props} />;
}
