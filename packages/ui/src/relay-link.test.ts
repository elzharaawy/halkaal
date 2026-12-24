import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRelayLink } from './relay-link';

const KEY = 'test.onRelay';
let answer: () => Promise<Response>;
const venue = () =>
  Promise.resolve(new Response(JSON.stringify({ mode: 'relay' }), { status: 200 }));
const nothing = () => Promise.reject(new TypeError('Failed to fetch'));

describe('the link to the Relay', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.setItem(KEY, '1');
    answer = venue;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => answer()),
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('stays up when the Relay answers that only the cloud is out of reach', () => {
    const link = createRelayLink('/api/v1', KEY);
    link.report(503, 'CLOUD_UNREACHABLE');
    expect(link.get().reachable).toBe(true);
    link.report(503, 'RELAY_NOT_READY');
    expect(link.get().reachable).toBe(false);
    link.report(200);
    expect(link.get().reachable).toBe(true);
  });

  it('asks the Relay itself before believing one dropped request (a network card went off)', async () => {
    const link = createRelayLink('/api/v1', KEY);
    link.report(null);
    await vi.advanceTimersByTimeAsync(50);
    expect(link.get().reachable).toBe(true);
    // The first look falls in the same moment; the second answers.
    answer = vi.fn().mockImplementationOnce(nothing).mockImplementation(venue);
    link.report(null);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(answer).toHaveBeenCalledTimes(2);
    expect(link.get().reachable).toBe(true);
  });

  it('is down once nothing answers twice, and back with the next heartbeat', async () => {
    const link = createRelayLink('/api/v1', KEY);
    await link.detect();
    answer = nothing;
    link.report(null);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(link.get().reachable).toBe(false);
    answer = venue;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(link.get().reachable).toBe(true);
  });
});
