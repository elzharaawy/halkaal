import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keepFresh, REFRESH_MS } from './keep-fresh';

/** Just enough of a page: it can be hidden, shown, and listened to. */
class Page extends EventTarget {
  visibilityState = 'visible';
  turn(state: 'visible' | 'hidden') {
    this.visibilityState = state;
    this.dispatchEvent(new Event('visibilitychange'));
  }
}

describe('keepFresh', () => {
  const refresh = vi.fn();
  let page: Page;
  let stop: () => void;
  beforeEach(() => {
    vi.useFakeTimers();
    refresh.mockClear();
    page = new Page();
    stop = keepFresh(refresh, page as unknown as Document);
  });
  afterEach(() => {
    stop();
    vi.useRealTimers();
  });

  it('reads again every 30 s while the page is in view', () => {
    vi.advanceTimersByTime(REFRESH_MS * 3);
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it('asks for nothing in the background, and at once when the guest comes back', () => {
    page.turn('hidden');
    vi.advanceTimersByTime(REFRESH_MS * 10);
    expect(refresh).not.toHaveBeenCalled();
    page.turn('visible');
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('does not ask on every switch between two apps', () => {
    for (let i = 0; i < 10; i++) {
      page.turn('hidden');
      vi.advanceTimersByTime(1_000);
      page.turn('visible');
    }
    expect(refresh).not.toHaveBeenCalled();
  });

  it('stops when the page is left', () => {
    stop();
    vi.advanceTimersByTime(REFRESH_MS * 3);
    page.turn('visible');
    expect(refresh).not.toHaveBeenCalled();
  });
});
