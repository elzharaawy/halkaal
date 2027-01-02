import type { Receipt } from '@tably/domain';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Badge,
  Button,
  ConnectionStatus,
  PinPad,
  ReceiptPaper,
  SegmentedControl,
  StatusPill,
  UnpairedNotice,
  cn,
  initials,
  pressAmountKey,
  unpairedBy,
  type AmountKey,
} from './index';

afterEach(cleanup);

describe('Button', () => {
  it('renders a button of type="button" with the primary variant by default', () => {
    render(<Button>Save</Button>);
    const btn = screen.getByRole('button', { name: 'Save' });
    expect(btn.getAttribute('type')).toBe('button');
    expect(btn.className).toContain('bg-primary');
  });

  it('can render its child instead (asChild)', () => {
    render(
      <Button asChild variant="outline">
        <a href="/x">Go</a>
      </Button>,
    );
    const link = screen.getByRole('link', { name: 'Go' });
    expect(link.className).toContain('border-border');
  });
});

describe('a tablet or screen that is not let in any more', () => {
  it('tells a revoked one from a session that ended', () => {
    expect(unpairedBy(401, 'DEVICE_REVOKED')).toBe('revoked');
    expect(unpairedBy(401, 'DEVICE_UNAUTHORIZED')).toBe('unknown');
    expect(unpairedBy(401, 'UNAUTHORIZED')).toBeNull();
    expect(unpairedBy(403, 'NOT_A_KITCHEN_DISPLAY')).toBeNull();
    expect(unpairedBy(503, undefined)).toBeNull();
  });

  it('says what happened, that nothing saved is lost, and what to do', () => {
    render(<UnpairedNotice why="revoked" device="tablet" />);
    const said = screen.getByRole('alert').textContent;
    expect(said).toContain('This tablet was revoked in HQ.');
    expect(said).toContain('go on with another tablet');
    expect(said).toContain('pair it with a new code');
    cleanup();
    render(<UnpairedNotice why="unknown" device="screen" />);
    expect(screen.getByRole('alert').textContent).toContain('This screen is not paired any more.');
  });
});

describe('Badge / StatusPill', () => {
  it('applies the tone', () => {
    render(<Badge tone="success">Paid</Badge>);
    expect(screen.getByText('Paid').className).toContain('text-success');
    expect(screen.getByText('Paid').className).toContain('bg-success-soft');
    render(<StatusPill tone="warning">Preparing</StatusPill>);
    expect(screen.getByText('Preparing').className).toContain('rounded-full');
  });
});

describe('PinPad', () => {
  it('calls onComplete once the PIN is complete', () => {
    const onComplete = vi.fn();
    render(<PinPad length={4} onComplete={onComplete} />);
    for (const d of ['1', '2', '3']) fireEvent.click(screen.getByRole('button', { name: d }));
    expect(onComplete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '4' }));
    expect(onComplete).toHaveBeenCalledWith('1234');
  });

  it('supports delete and the keyboard', () => {
    const onComplete = vi.fn();
    render(<PinPad length={4} onComplete={onComplete} />);
    const pad = screen.getByRole('group', { name: 'Enter your PIN' });
    fireEvent.keyDown(pad, { key: '9' });
    fireEvent.keyDown(pad, { key: '9' });
    fireEvent.click(screen.getByRole('button', { name: 'Delete last digit' }));
    for (const key of ['1', '2', '3']) fireEvent.keyDown(pad, { key });
    expect(onComplete).toHaveBeenCalledWith('9123');
  });

  it.each(['1234', '12345', '123456'])('takes a PIN of 4 to 6 digits whole: %s', (pin) => {
    const onComplete = vi.fn();
    render(<PinPad minLength={4} length={6} submitLabel="Sign in" onComplete={onComplete} />);
    const signIn = () => screen.getByRole('button', { name: 'Sign in' });
    for (const d of pin.slice(0, 3)) fireEvent.click(screen.getByRole('button', { name: d }));
    expect(signIn().hasAttribute('disabled')).toBe(true);
    for (const d of pin.slice(3)) fireEvent.click(screen.getByRole('button', { name: d }));
    // Six digits is the longest there is: nothing left to wait for.
    if (pin.length < 6) {
      expect(onComplete).not.toHaveBeenCalled();
      fireEvent.click(signIn());
    }
    expect(onComplete.mock.calls).toEqual([[pin]]);
    // Cleared for the next try.
    expect(signIn().hasAttribute('disabled')).toBe(true);
  });

  it('takes Enter for a PIN of 4 to 6 digits, not before the fourth', () => {
    const onComplete = vi.fn();
    render(<PinPad minLength={4} length={6} onComplete={onComplete} />);
    const pad = screen.getByRole('group');
    for (const key of ['1', '2', '3', 'Enter']) fireEvent.keyDown(pad, { key });
    expect(onComplete).not.toHaveBeenCalled();
    for (const key of ['4', '5', 'Enter']) fireEvent.keyDown(pad, { key });
    expect(onComplete.mock.calls).toEqual([['12345']]);
  });

  it('keeps the PIN when another button confirms it, and stops at the longest', () => {
    const onChange = vi.fn();
    render(<PinPad minLength={4} length={6} onChange={onChange} />);
    const pad = screen.getByRole('group');
    for (const key of ['1', '2', '3', '4', '5', '6', '7']) fireEvent.keyDown(pad, { key });
    expect(onChange).toHaveBeenLastCalledWith('123456');
    expect(screen.getByLabelText('6 digits entered')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
  });

  it('ignores input when disabled', () => {
    const onComplete = vi.fn();
    render(<PinPad length={4} onComplete={onComplete} disabled />);
    const pad = screen.getByRole('group');
    for (const key of ['1', '2', '3', '4']) fireEvent.keyDown(pad, { key });
    expect(onComplete).not.toHaveBeenCalled();
  });
});

describe('ConnectionStatus', () => {
  it('says offline is a working state, in amber', () => {
    render(<ConnectionStatus state="offline" />);
    const pill = screen.getByRole('status');
    expect(pill.textContent).toBe('Offline · working locally');
    expect(pill.className).toContain('text-warning');
  });
  it('says plainly when the tablet cannot reach the Relay, in red', () => {
    render(<ConnectionStatus state="relay-offline" />);
    const pill = screen.getByRole('status');
    expect(pill.textContent).toBe('Relay offline');
    expect(pill.className).toContain('text-danger');
  });
  it('counts what is waiting to sync', () => {
    render(<ConnectionStatus state="syncing" pending={12} />);
    expect(screen.getByRole('status').textContent).toBe('Syncing 12');
  });
});

describe('SegmentedControl', () => {
  it('selects one option', () => {
    const onChange = vi.fn();
    render(
      <SegmentedControl
        label="Range"
        value="today"
        options={[
          { value: 'today', label: 'Today' },
          { value: 'week', label: 'Week' },
        ]}
        onChange={onChange}
      />,
    );
    expect(screen.getByRole('tab', { name: 'Today' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('tab', { name: 'Week' }));
    expect(onChange).toHaveBeenCalledWith('week');
  });
});

describe('cn', () => {
  it('keeps a type-scale size next to a text colour', () => {
    expect(cn('text-body-sm', 'text-muted-foreground')).toBe('text-body-sm text-muted-foreground');
    expect(cn('text-body', 'text-title')).toBe('text-title');
  });
  it('makes initials', () => {
    expect(initials('Priya Shah')).toBe('PS');
    expect(initials('marco')).toBe('M');
  });
});

describe('pressAmountKey', () => {
  it('builds dollar amounts with at most two decimals', () => {
    const type = (keys: string) =>
      [...keys].reduce((v, k) => pressAmountKey(v, (k === '<' ? 'back' : k) as AmountKey), '');
    expect(type('50')).toBe('50');
    expect(type('12.505')).toBe('12.50');
    expect(type('.5')).toBe('0.5');
    expect(type('007')).toBe('7');
    expect(type('1..2')).toBe('1.2');
    expect(type('12<')).toBe('1');
    expect(type('123456789')).toBe('1234567');
  });
});

describe('ReceiptPaper', () => {
  const receipt: Receipt = {
    businessName: 'Nonna',
    legalName: null,
    taxNumber: null,
    locationName: 'High St',
    address: [],
    orderNumber: 12,
    tableName: '4',
    orderType: 'dine_in',
    serverName: 'Marco',
    openedAt: '2026-03-01T12:00:00Z',
    closedAt: null,
    timezone: 'UTC',
    lines: [{ name: 'Soup', quantity: 1, modifiers: [], netMinor: 1000, complimentary: 0 }],
    subtotalMinor: 1000,
    taxes: [{ ratePpm: 100_000, taxMinor: 100 }],
    totalMinor: 1100,
    payments: [],
    paidMinor: 0,
    tipsMinor: 0,
    refundedMinor: 0,
    refundedTipsMinor: 0,
    balanceMinor: 1100,
    footer: 'Thank you',
    logoPhotoId: null,
  };

  it('says NOT PAID and what is due on a bill before payment', () => {
    render(<ReceiptPaper receipt={receipt} logoUrl={null} />);
    const paper = screen.getByRole('article', { name: 'Bill' });
    expect(paper.textContent).toContain('NOT PAID');
    expect(paper.textContent).toContain('Balance due$11.00');
    expect(paper.textContent).not.toContain('Paid in full');
  });

  it('says COPY on a paid receipt that was printed before, and on nothing else', () => {
    const paid = { ...receipt, closedAt: '2026-03-01T13:00:00Z', paidMinor: 1100, balanceMinor: 0 };
    const { rerender } = render(<ReceiptPaper receipt={{ ...paid, copy: true }} logoUrl={null} />);
    expect(screen.getByRole('article', { name: 'Receipt' }).textContent).toContain('COPY');
    rerender(<ReceiptPaper receipt={paid} logoUrl={null} />);
    expect(screen.getByRole('article').textContent).not.toContain('COPY');
  });

  it('is the receipt as it was once the bill is paid', () => {
    render(
      <ReceiptPaper
        receipt={{
          ...receipt,
          closedAt: '2026-03-01T13:00:00Z',
          paidMinor: 1100,
          balanceMinor: 0,
        }}
        logoUrl={null}
      />,
    );
    const paper = screen.getByRole('article', { name: 'Receipt' });
    expect(paper.textContent).not.toContain('NOT PAID');
    expect(paper.textContent).toContain('Paid in full$11.00');
  });
});
