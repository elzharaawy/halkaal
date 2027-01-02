import type { StaffStatus } from '@tably/domain';
import { cn, StatusPill } from '@tably/ui';
import type { ComponentProps } from 'react';

/** What the staff list and one person's page share (docs/design/staff). */

/** A status as the staff designs draw it: the dot stands a little further from the word than elsewhere. */
export function StaffPill({ className, ...props }: ComponentProps<typeof StatusPill>) {
  return <StatusPill className={cn('gap-0.75', className)} {...props} />;
}

export function StaffStatusPill({ status, isActive }: { status: StaffStatus; isActive: boolean }) {
  if (!isActive) return <StaffPill>Inactive</StaffPill>;
  switch (status) {
    case 'on_shift':
      return <StaffPill tone="success">On shift</StaffPill>;
    case 'on_break':
      return <StaffPill tone="info">On a break</StaffPill>;
    case 'not_in_yet':
      return <StaffPill tone="warning">Not in yet</StaffPill>;
    case 'on_leave':
      return <StaffPill>On leave</StaffPill>;
    case 'off_duty':
      return <StaffPill>Off duty</StaffPill>;
  }
}

/** "$58,000 / yr" */
export const salaryLabel = (minor: number): string =>
  `${(minor / 100).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  })} / yr`;

/** "PTO left", "Sick left": a policy's name without its last word when that is "leave". */
export const leaveLeftLabel = (policyName: string): string =>
  `${policyName.replace(/(?<=\S)\s+leave$/i, '')} left`;
