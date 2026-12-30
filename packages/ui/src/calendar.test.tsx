import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addMonths, Calendar, monthWeeks } from './index';

afterEach(cleanup);

describe('days without a time zone', () => {
  it('keeps the day of the month, or takes the last one there is', () => {
    expect(addMonths('2026-12-30', -1)).toBe('2026-11-30');
    expect(addMonths('2026-12-31', -1)).toBe('2026-11-30');
    expect(addMonths('2026-12-31', 2)).toBe('2027-02-28');
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');
  });
  it('lays a month out in weeks from Sunday', () => {
    const weeks = monthWeeks('2026-12-30'); // December 1, 2026 is a Tuesday
    expect(weeks).toHaveLength(5);
    expect(weeks[0]).toEqual([null, null, ...[1, 2, 3, 4, 5].map((d) => `2026-12-0${d}`)]);
    expect(weeks[4]).toEqual([...[27, 28, 29, 30, 31].map((d) => `2026-12-${d}`), null, null]);
  });
});

describe('Calendar', () => {
  const day = (name: string) => screen.getByRole('button', { name });
  const key = (k: string) => fireEvent.keyDown(document.activeElement!, { key: k });

  it('starts on the day given as today, whatever the browser says, and picks a day', () => {
    const onPick = vi.fn();
    render(<Calendar today="2026-12-17" max="2026-12-17" onPick={onPick} />);
    const today = day('Thursday, December 17, 2026');
    expect(document.activeElement).toBe(today);
    expect(today.getAttribute('aria-current')).toBe('date');
    fireEvent.click(day('Monday, December 14, 2026'));
    expect(onPick).toHaveBeenCalledWith('2026-12-14');
  });

  it('moves with the keys, across months, never past the last day', () => {
    render(<Calendar today="2026-12-02" max="2026-12-02" onPick={() => undefined} />);
    key('ArrowRight');
    expect(document.activeElement).toBe(day('Wednesday, December 2, 2026'));
    expect(day('Thursday, December 3, 2026').hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: 'Next month' }).hasAttribute('disabled')).toBe(true);
    key('ArrowUp');
    expect(document.activeElement).toBe(day('Wednesday, November 25, 2026'));
    key('Home');
    expect(document.activeElement).toBe(day('Sunday, November 22, 2026'));
    key('End');
    expect(document.activeElement).toBe(day('Saturday, November 28, 2026'));
    key('PageUp');
    expect(document.activeElement).toBe(day('Wednesday, October 28, 2026'));
    key('PageDown');
    key('PageDown');
    expect(document.activeElement).toBe(day('Wednesday, December 2, 2026'));
  });

  it('keeps the focus on the month buttons', () => {
    render(<Calendar today="2026-12-17" value="2026-12-10" onPick={() => undefined} />);
    expect(document.activeElement).toBe(day('Thursday, December 10, 2026'));
    const back = screen.getByRole('button', { name: 'Previous month' });
    back.focus();
    fireEvent.click(back);
    expect(document.activeElement).toBe(back);
    expect(screen.getByRole('grid', { name: 'November 2026' })).toBeTruthy();
  });
});
