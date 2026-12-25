import { useCallback, useEffect, useState } from 'react';

/** What the console reads: checked before it is shown. */
interface Shape<T> {
  parse: (value: unknown) => T;
}

/** Read a console address again and again (the Relay is this same PC, so it is cheap). Null until the first answer. */
export function usePoll<T>(url: string, shape: Shape<T>, ms: number) {
  const [answer, setAnswer] = useState<{ url: string; data: T } | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const res = await fetch(url);
        if (res.ok) {
          const data = shape.parse(await res.json());
          if (live) setAnswer({ url, data });
        }
      } catch {
        // The status poll already shows when the Relay service is not answering.
      }
      if (live) timer = setTimeout(() => void load(), ms);
    };
    void load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [url, shape, ms, tick]);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { data: answer?.url === url ? answer.data : null, reload };
}
