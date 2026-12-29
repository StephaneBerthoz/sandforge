import { afterEach, describe, expect, it, vi } from 'vitest';
import { lazy, Suspense, type FC } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { holdForADay } from './reactHold';

let root: Root | undefined;
let letGo: (() => void) | undefined;

afterEach(() => {
  letGo?.();
  letGo = undefined;
  flushSync(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

/** A plain Suspense around a part that comes when told, its fallback shown. */
function plainSuspense(): { container: HTMLElement; come: () => void } {
  let come: () => void = () => undefined;
  const code = new Promise<{ default: FC }>((resolve) => {
    come = () => resolve({ default: () => <p id="part">In</p> });
  });
  const Part = lazy(() => code);
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() =>
    root?.render(
      <Suspense fallback={<p id="wait">…</p>}>
        <Part />
      </Suspense>,
    ),
  );
  expect(container.querySelector('#wait')).not.toBeNull();
  return { container, come };
}

describe('holdForADay', () => {
  it('keeps back for good what React holds after its fallback', async () => {
    const { container, come } = plainSuspense();
    letGo = holdForADay();

    come();
    // Twice what React holds it by its real clock.
    await new Promise((resolve) => setTimeout(resolve, 600));

    expect(container.querySelector('#part')).toBeNull();
  });

  it('gives the clock back, and a part held after that comes as it always did', async () => {
    const real = performance.now();
    holdForADay()();
    expect(performance.now()).toBeGreaterThanOrEqual(real);

    const { container, come } = plainSuspense();
    come();
    await vi.waitFor(() => expect(container.querySelector('#part')).not.toBeNull(), {
      timeout: 10_000,
    });
  });
});
