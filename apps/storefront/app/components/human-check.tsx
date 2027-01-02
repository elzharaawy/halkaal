import { FAKE_HUMAN_TOKEN } from '@tably/domain';
import { useEffect, useRef } from 'react';

/** Cloudflare Turnstile's script; the CSP lets it (and its frame) in only when a site key is set (`security.ts`). */
export const TURNSTILE_SCRIPT =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

interface Turnstile {
  render(el: HTMLElement, options: Record<string, unknown>): string;
  reset(id: string): void;
  remove(id: string): void;
}
declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

let loading: Promise<Turnstile> | null = null;
function loadTurnstile(): Promise<Turnstile> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT;
    script.async = true;
    script.onload = () =>
      window.turnstile ? resolve(window.turnstile) : reject(new Error('Turnstile missing'));
    script.onerror = () => {
      loading = null;
      reject(new Error('Turnstile did not load'));
    };
    document.head.appendChild(script);
  });
  return loading;
}

/**
 * The checkout's "are you a person" check (slice 9). With a site key: the Turnstile widget, whose token goes with the
 * order (single use: `resetKey` changing asks for a fresh one after a refused checkout). Without one (development and
 * tests): the API's fake check, passed at once.
 */
export function HumanCheck({
  siteKey,
  onToken,
  resetKey,
}: {
  siteKey: string | null;
  onToken: (token: string | null) => void;
  resetKey: unknown;
}) {
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  const report = useRef(onToken);
  useEffect(() => {
    report.current = onToken;
  });

  useEffect(() => {
    if (!siteKey) {
      report.current(FAKE_HUMAN_TOKEN);
      return;
    }
    let gone = false;
    loadTurnstile()
      .then((t) => {
        if (gone || !box.current) return;
        widget.current = t.render(box.current, {
          sitekey: siteKey,
          action: 'checkout',
          callback: (token: string) => report.current(token),
          'expired-callback': () => report.current(null),
          'error-callback': () => report.current(null),
        });
      })
      .catch(() => report.current(null));
    return () => {
      gone = true;
      if (widget.current) window.turnstile?.remove(widget.current);
      widget.current = null;
    };
  }, [siteKey]);

  useEffect(() => {
    if (!siteKey || !widget.current) return;
    report.current(null);
    window.turnstile?.reset(widget.current);
  }, [resetKey, siteKey]);

  return siteKey ? <div ref={box} data-testid="human-check" className="min-h-8" /> : null;
}
