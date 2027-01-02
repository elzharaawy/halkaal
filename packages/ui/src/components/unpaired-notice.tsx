import type { ReactNode } from 'react';
import type { Unpaired } from '../unpaired';

const SAVED = {
  tablet:
    'Orders, payments and the cash drawer that it saved are safe: go on with another tablet. To use this one again, pair it with a new code.',
  screen:
    'Its tickets are safe and show on the other kitchen screens. To use this one again, pair it with a new code.',
};

/** Above the pairing screen of a device that lost its pairing: what happened, and that nothing saved is lost. */
export function UnpairedNotice({
  why,
  device,
  children,
}: {
  why: Unpaired;
  device: 'tablet' | 'screen';
  children?: ReactNode;
}) {
  return (
    <div
      role="alert"
      className="grid w-full gap-0.5 rounded-md bg-warning-soft px-1.5 py-1 text-body-lg text-foreground"
    >
      <p className="font-semibold">
        {why === 'revoked'
          ? `This ${device} was revoked in HQ.`
          : `This ${device} is not paired any more.`}
      </p>
      <p>{SAVED[device]}</p>
      {children}
    </div>
  );
}
