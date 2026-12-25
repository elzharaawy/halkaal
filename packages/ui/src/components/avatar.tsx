import { cva, type VariantProps } from 'class-variance-authority';
import * as React from 'react';
import { cn } from '../lib/cn';

const avatarVariants = cva(
  'inline-flex shrink-0 select-none items-center justify-center rounded-full font-semibold',
  {
    variants: {
      tone: {
        primary: 'bg-primary text-on-primary',
        soft: 'bg-primary-soft text-primary',
        neutral: 'bg-muted text-foreground',
      },
      size: {
        sm: 'size-4 text-caption',
        md: 'size-5 text-body-sm',
        lg: 'size-6 text-body-lg',
      },
    },
    defaultVariants: { tone: 'neutral', size: 'md' },
  },
);

/** Initials from a display name: "Priya Shah" → "PS". */
export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => p[0]!.toUpperCase())
    .join('')
    .slice(0, 2);
}

export interface AvatarProps
  extends React.HTMLAttributes<HTMLSpanElement>, VariantProps<typeof avatarVariants> {
  /** The person's (or place's) name; the avatar shows its initials. */
  name: string;
}

/** Round initials badge for people and locations (design: "PS", "AM", "NK"). */
export function Avatar({ name, tone, size, className, ...props }: AvatarProps) {
  return (
    <span aria-hidden className={cn(avatarVariants({ tone, size }), className)} {...props}>
      {initials(name)}
    </span>
  );
}

/** The square teal "T" brand mark used in every top bar. */
export function BrandMark({ className, ...props }: React.HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      aria-hidden
      className={cn(
        'inline-flex size-4.5 shrink-0 items-center justify-center rounded-md bg-primary text-title-sm font-semibold text-on-primary',
        className,
      )}
      {...props}
    >
      T
    </span>
  );
}
