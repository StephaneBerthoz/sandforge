import { useEffect, useState } from 'react';

/**
 * The time, read again every `everyMs` while the page is shown: a list that
 * says "14 seconds ago" takes one of these for all its lines. Nothing ticks
 * while the page is hidden; shown again, it reads the time at once.
 *
 * @param everyMs - Milliseconds between two reads, or null to read it once.
 * @returns Epoch milliseconds.
 */
export function useNow(everyMs: number | null): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (everyMs === null) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const read = (): void => setNow(Date.now());
    const follow = (): void => {
      clearInterval(timer);
      timer = undefined;
      if (document.hidden) return;
      read();
      timer = setInterval(read, everyMs);
    };
    follow();
    document.addEventListener('visibilitychange', follow);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', follow);
    };
  }, [everyMs]);

  return now;
}
