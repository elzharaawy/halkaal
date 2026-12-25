import { cva, type VariantProps } from 'class-variance-authority';
import * as React from 'react';
import { cn } from '../lib/cn';

export const badgeVariants = cva(
  'inline-flex h-3 items-center gap-0.5 whitespace-nowrap rounded-sm px-1 text-caption font-medium',
  {
    variants: {
      /** One meaning per colour everywhere (design: status pills). */
      tone: {
        neutral: 'bg-muted text-muted-foreground',
        primary: 'bg-primary-soft text-primary',
        success: 'bg-success-soft text-success',
        warning: 'bg-warning-soft text-warning',
        danger: 'bg-danger-soft text-danger',
        info: 'bg-info-soft text-info',
      },
    },
    defaultVariants: { tone: 'neutral' },
  },
);

export type BadgeTone = NonNullable<VariantProps<typeof badgeVariants>['tone']>;

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, tone, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ tone }), className)} {...props} />;
}

const dotTone: Record<BadgeTone, string> = {
  neutral: 'bg-muted-foreground',
  primary: 'bg-primary',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
  info: 'bg-info',
};

export interface StatusPillProps extends Omit<BadgeProps, 'tone'> {
  tone?: BadgeTone;
  /** Animate the dot, e.g. for "in progress" states. */
  pulse?: boolean;
}

/** Rounded status label with a coloured dot, e.g. order and ticket states. */
export function StatusPill({
  className,
  tone = 'neutral',
  pulse = false,
  children,
  ...props
}: StatusPillProps) {
  return (
    <span
      className={cn(badgeVariants({ tone }), 'rounded-full px-1.5 text-body-sm', className)}
      {...props}
    >
      <span
        aria-hidden
        className={cn('size-0.75 shrink-0 rounded-full', dotTone[tone], pulse && 'animate-pulse')}
      />
      {children}
    </span>
  );
}
