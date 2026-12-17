import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Badge, Button, PinPad, StatusPill } from './index';
import { tokens } from './tokens';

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
    expect(link.className).toContain('border-input');
  });
});

describe('Badge / StatusPill', () => {
  it('applies the tone', () => {
    render(<Badge tone="success">Paid</Badge>);
    expect(screen.getByText('Paid').className).toContain('text-success');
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

  it('ignores input when disabled', () => {
    const onComplete = vi.fn();
    render(<PinPad length={4} onComplete={onComplete} disabled />);
    const pad = screen.getByRole('group');
    for (const key of ['1', '2', '3', '4']) fireEvent.keyDown(pad, { key });
    expect(onComplete).not.toHaveBeenCalled();
  });
});

describe('tokens', () => {
  it('styles.css mirrors the colour tokens', () => {
    const css = readFileSync(path.resolve(process.cwd(), 'src/styles.css'), 'utf8').toLowerCase();
    for (const theme of Object.values(tokens.color)) {
      for (const value of Object.values(theme)) expect(css).toContain(value.toLowerCase());
    }
    expect(css).toContain('--spacing: 8px');
    expect(css).toContain('--radius-md: 8px');
    expect(tokens.color.light.primary).toBe('#0F766E');
  });
});
