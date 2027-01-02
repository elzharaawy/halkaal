import { Delete } from 'lucide-react';
import * as React from 'react';
import { cn } from '../lib/cn';
import { Button } from './button';

export interface PinPadProps {
  /** The most digits it takes. Reaching it completes the entry. */
  length?: number;
  /**
   * The fewest digits of a complete entry, when that varies: a staff PIN is 4 to 6 digits and nobody but its owner knows
   * how many, so the pad gets a button (and takes Enter) to say it is done. Left out for a code of a fixed length.
   */
  minLength?: number;
  /** Called with the complete entry, which is then cleared. Left out: the PIN stays, and is read with `onChange`. */
  onComplete?: (pin: string) => void;
  /** The button's text, where the length varies. */
  submitLabel?: string;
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
  minLength = length,
  onComplete,
  submitLabel = 'Continue',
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
      if (onComplete && next.length === length) {
        onComplete(next);
        setPin('');
      }
    },
    [length, onChange, onComplete],
  );

  const varies = minLength < length;
  const ready = !disabled && pin.length >= minLength;
  const submit = () => {
    if (!ready || !onComplete) return;
    onComplete(pin);
    setPin('');
  };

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
    else if (event.key === 'Enter' && onComplete && ready) submit();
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
        <div className="text-title-sm font-semibold text-foreground">{label}</div>
        <div
          className="flex gap-2"
          aria-live="polite"
          aria-label={
            varies ? `${pin.length} digits entered` : `${pin.length} of ${length} digits entered`
          }
        >
          {Array.from({ length: Math.max(minLength, pin.length) }, (_, i) => (
            <span
              key={i}
              data-filled={i < pin.length}
              className={cn(
                'size-2 rounded-full border-2 border-border transition-colors',
                'data-[filled=true]:border-primary data-[filled=true]:bg-primary',
                error && 'border-danger',
              )}
            />
          ))}
        </div>
        <div role="alert" className="min-h-3 text-body text-danger">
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
                'flex h-9 items-center justify-center rounded-lg border bg-surface transition-colors',
                'hover:bg-muted active:bg-primary-soft disabled:opacity-40',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                isDigit ? 'text-display text-foreground' : 'text-body-lg text-muted-foreground',
              )}
            >
              {key === 'back' ? (
                <Delete className="size-3 text-foreground" aria-hidden />
              ) : key === 'clear' ? (
                'Clear'
              ) : (
                key
              )}
            </button>
          );
        })}
      </div>
      {varies && onComplete ? (
        <Button size="lg" className="w-full" disabled={!ready} onClick={submit}>
          {submitLabel}
        </Button>
      ) : null}
    </div>
  );
}
