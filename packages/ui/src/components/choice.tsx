import { Check } from 'lucide-react';
import { RadioGroup } from 'radix-ui';
import * as React from 'react';
import { cn } from '../lib/cn';

export interface ChoiceTrackProps<T extends string> {
  /** The id of the text that names it. */
  labelledBy: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  className?: string;
}

/**
 * One of two or three on a grey track, all of equal width (design: Template Customizer). A setting, so radio buttons: the
 * arrow keys move the choice. `SegmentedControl` is for tabs that switch what is shown.
 */
export function ChoiceTrack<T extends string>({
  labelledBy,
  value,
  options,
  onChange,
  className,
}: ChoiceTrackProps<T>) {
  return (
    <RadioGroup.Root
      aria-labelledby={labelledBy}
      value={value}
      onValueChange={(v) => onChange(v as T)}
      className={cn(
        'grid h-5 auto-cols-fr grid-flow-col gap-0.5 rounded-lg bg-muted p-0.5',
        className,
      )}
    >
      {options.map((o) => (
        <RadioGroup.Item
          key={o.value}
          value={o.value}
          className="min-w-0 truncate rounded-sm border border-transparent px-0.5 text-body text-foreground transition-colors hover:border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary data-[state=checked]:border-primary data-[state=checked]:bg-surface data-[state=checked]:font-medium"
        >
          {o.label}
        </RadioGroup.Item>
      ))}
    </RadioGroup.Root>
  );
}

/** Colours to choose from. Put `Swatch`es in it, and whatever stands between them. */
export function SwatchGroup<T extends string>({
  label,
  value,
  onChange,
  className,
  children,
}: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <RadioGroup.Root
      aria-label={label}
      value={value}
      onValueChange={(v) => onChange(v as T)}
      className={className}
    >
      {children}
    </RadioGroup.Root>
  );
}

/** One colour, by its name; the chosen one has a check. `md` is 28px in a cell of 36, `sm` 20px in one of 40 by 32. */
export function Swatch({
  value,
  label,
  color,
  checkColor,
  size = 'md',
}: {
  value: string;
  label: string;
  color: string;
  checkColor: string;
  size?: 'sm' | 'md';
}) {
  return (
    <RadioGroup.Item
      value={value}
      aria-label={label}
      title={label}
      className={cn(
        'flex shrink-0 items-center justify-center rounded-md hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
        size === 'md'
          ? 'size-4.5'
          : 'h-4 w-5 border border-transparent data-[state=checked]:border-primary',
      )}
    >
      <span
        aria-hidden
        style={{ backgroundColor: color, color: checkColor }}
        className={cn(
          'flex items-center justify-center rounded-full',
          size === 'md' ? 'size-3.5' : 'size-2.5 border border-border',
        )}
      >
        <RadioGroup.Indicator>
          <Check className={size === 'md' ? 'size-2' : 'size-1.5'} />
        </RadioGroup.Indicator>
      </span>
    </RadioGroup.Item>
  );
}
