import { Delete } from 'lucide-react';
import * as React from 'react';
import { cn } from '../lib/cn';

export interface PinPadProps {
  /** Number of digits in a complete PIN (4–6). */
  length?: number;
  /** Called once the PIN reaches `length` digits. */
  onComplete: (pin: string) => void;
  onChange?: (pin: string) => void;
  disabled?: boolean;
  /** Error message shown under the dots (the entry is already cleared once a PIN completes). */
  error?: string | null;
  label?: string;
  className?: string;
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clear', '0', 'back'] as const;

/** Touch-first PIN entry for staff sign-in on terminals. Also accepts the keyboard. */
export function PinPad({
  length = 4,
  onComplete,
  onChange,
  disabled = false,
  error = null,
  label = 'Enter your PIN',
  className,
}: PinPadProps) {
  const [pin, setPin] = React.useState('');

  const update = React.useCallback(
    (next: string) => {
      setPin(next);
      onChange?.(next);
      if (next.length === length) {
        onComplete(next);
        setPin('');
      }
    },
    [length, onChange, onComplete],
  );

  const press = React.useCallback(
    (key: (typeof KEYS)[number]) => {
      if (disabled) return;
      if (key === 'clear') update('');
      else if (key === 'back') update(pin.slice(0, -1));
      else if (pin.length < length) update(pin + key);
    },
    [disabled, length, pin, update],
  );

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (/^\d$/.test(event.key)) press(event.key as (typeof KEYS)[number]);
    else if (event.key === 'Backspace') press('back');
    else if (event.key === 'Escape') press('clear');
    else return;
    event.preventDefault();
  };

  return (
    <div
      role="group"
      aria-label={label}
      tabIndex={0}
      onKeyDown={onKeyDown}
      className={cn('flex w-full max-w-40 flex-col items-center gap-3 outline-none', className)}
    >
      <div className="flex flex-col items-center gap-1">
        <div className="text-sm font-medium text-muted-foreground">{label}</div>
        <div
          className="flex gap-2"
          aria-live="polite"
          aria-label={`${pin.length} of ${length} digits entered`}
        >
          {Array.from({ length }, (_, i) => (
            <span
              key={i}
              data-filled={i < pin.length}
              className={cn(
                'size-2 rounded-full border-2 border-input transition-colors',
                'data-[filled=true]:border-primary data-[filled=true]:bg-primary',
                error && 'border-danger',
              )}
            />
          ))}
        </div>
        <div role="alert" className="min-h-3 text-sm text-danger">
          {error}
        </div>
      </div>
      <div className="grid w-full grid-cols-3 gap-1.5">
        {KEYS.map((key) => {
          const isDigit = key !== 'clear' && key !== 'back';
          return (
            <button
              key={key}
              type="button"
              disabled={disabled || (key === 'back' && pin.length === 0)}
              onClick={() => press(key)}
              aria-label={key === 'back' ? 'Delete last digit' : key === 'clear' ? 'Clear' : key}
              className={cn(
                'flex h-9 items-center justify-center rounded-lg text-2xl font-semibold transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40',
                isDigit
                  ? 'border bg-background hover:bg-muted active:bg-primary-subtle'
                  : 'text-base text-muted-foreground hover:bg-muted',
              )}
            >
              {key === 'back' ? (
                <Delete className="size-3" aria-hidden />
              ) : key === 'clear' ? (
                'Clear'
              ) : (
                key
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
