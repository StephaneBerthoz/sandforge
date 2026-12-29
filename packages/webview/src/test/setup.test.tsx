import { expect, it, vi } from 'vitest';
import { useEffect, type FC } from 'react';
import { render, screen } from '@testing-library/react';
import { PartSuspense } from '../components/ui/PartSuspense';
import { lazyPart } from '../utils/loadOnce';

/** Holds the thread, as a loaded machine does. */
function hold(milliseconds: number): void {
  const start = performance.now();
  while (performance.now() - start < milliseconds);
}

it('answers findBy* once a part drawn slowly has run its effects', async () => {
  let asked = false;
  const Part: FC = () => {
    // Past the five milliseconds a turn of React's scheduler lasts, the
    // effects wait for the next one.
    hold(10);
    useEffect(() => {
      asked = true;
    }, []);
    return <p>In</p>;
  };
  const Loaded = lazyPart(() => Promise.resolve({ default: Part }));
  // Before that turn, long enough for the timer findBy* ends on to be due.
  const drawn = new MutationObserver(() => {
    void (async () => {
      for (let turn = 0; turn < 50; turn++) await undefined;
      hold(5);
    })();
  });
  drawn.observe(document.body, { childList: true, subtree: true });

  try {
    render(
      <PartSuspense fallback={null}>
        <Loaded />
      </PartSuspense>,
    );
    await screen.findByText('In');

    expect(asked).toBe(true);
  } finally {
    drawn.disconnect();
  }
});

it('waits for what a busy machine takes more than a second over, and no longer than a wait says', async () => {
  let come = false;
  setTimeout(() => (come = true), 1_200);

  await expect(vi.waitFor(() => expect(come).toBe(true), { timeout: 50 })).rejects.toThrow();
  await vi.waitFor(() => expect(come).toBe(true));
  await expect(vi.waitUntil(() => come)).resolves.toBe(true);
});
