import { Delete } from 'lucide-react';
import * as React from 'react';
import { cn } from '../lib/cn';

export type AmountKey = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '.' | 'back';

const KEYS: AmountKey[] = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'back'];

/**
 * Apply one key to a typed amount ("50", "12.5"): at most two decimals, one dot, no leading zeros,
 * and at most 7 whole digits.
 */
export function pressAmountKey(value: string, key: AmountKey): string {
  if (key === 'back') return value.slice(0, -1);
  if (key === '.') {
    if (value.includes('.')) return value;
    return value === '' ? '0.' : `${value}.`;
  }
  const [whole = '', fraction] = value.split('.');
  if (fraction !== undefined) return fraction.length >= 2 ? value : value + key;
  if (whole === '0') return key;
  return whole.length >= 7 ? value : value + key;
}

export interface AmountPadProps {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  label?: string;
  className?: string;
}

/** Touch keypad for money (design: "touch and inputs", 72px keys). Also accepts the keyboard. */
export function AmountPad({
  value,
  onChange,
  disabled = false,
  label = 'Amount keypad',
  className,
}: AmountPadProps) {
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    const key: AmountKey | null = /^[0-9.]$/.test(e.key)
      ? (e.key as AmountKey)
      : e.key === 'Backspace'
        ? 'back'
        : null;
    if (key) {
      e.preventDefault();
      onChange(pressAmountKey(value, key));
    }
  };
  return (
    <div
      role="group"
      aria-label={label}
      tabIndex={0}
      onKeyDown={onKeyDown}
      className={cn('grid grid-cols-3 gap-1.5 outline-none', className)}
    >
      {KEYS.map((key) => (
        <button
          key={key}
          type="button"
          disabled={disabled || (key === 'back' && value === '')}
          onClick={() => onChange(pressAmountKey(value, key))}
          aria-label={key === 'back' ? 'Delete last digit' : key === '.' ? 'Decimal point' : key}
          className={cn(
            'flex h-9 items-center justify-center rounded-lg border bg-surface text-display text-foreground transition-colors',
            'hover:bg-muted active:bg-primary-soft disabled:opacity-40',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
          )}
        >
          {key === 'back' ? <Delete className="size-3" aria-hidden /> : key}
        </button>
      ))}
    </div>
  );
}
