/** How often an open menu is read again while the guest looks at it. */
export const REFRESH_MS = 30_000;
/** Coming back to the page reads it at once, unless it was read this recently. */
const RECENT_MS = 15_000;

/**
 * Runs `refresh` every 30 s while the page is in view, and when the guest comes back to it. A page in the background
 * asks for nothing. Returns what stops it.
 */
export function keepFresh(refresh: () => void, page: Document = document): () => void {
  let last = Date.now();
  const run = (atLeast: number) => {
    if (page.visibilityState !== 'visible' || Date.now() - last < atLeast) return;
    last = Date.now();
    refresh();
  };
  const timer = setInterval(() => run(0), REFRESH_MS);
  const onReturn = () => run(RECENT_MS);
  page.addEventListener('visibilitychange', onReturn);
  return () => {
    clearInterval(timer);
    page.removeEventListener('visibilitychange', onReturn);
  };
}
