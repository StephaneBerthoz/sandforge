import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FC, ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import '../../i18n';
import { lazyPart } from '../../utils/loadOnce';
import { PartBoundary } from './PartBoundary';
import { PartSuspense } from './PartSuspense';

/*
 * Rendered as the webview renders, outside act(), which lifts the 300 ms React
 * holds back the content of a boundary after its fallback was shown.
 */

/*
 * A machine busy with other files can take 200 ms over any one of these: a
 * part held back takes 300 ms each time it is tried.
 */
const TIMED = { retry: 2 };

let root: Root | undefined;

function mount(element: ReactElement): HTMLElement {
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() => root?.render(element));
  return container;
}

/** The milliseconds until `selector` is in `container`, at most two seconds. */
async function timeUntil(container: HTMLElement, selector: string): Promise<number> {
  const start = performance.now();
  await vi.waitFor(() => expect(container.querySelector(selector)).not.toBeNull(), {
    interval: 5,
    timeout: 2000,
  });
  return performance.now() - start;
}

/** A part whose code comes, or fails, when the test says so. */
function partOnItsWay(content: ReactElement): {
  Part: FC;
  come: () => void;
  fail: (reason: Error) => void;
} {
  let come: () => void = () => undefined;
  let fail: (reason: Error) => void = () => undefined;
  const code = new Promise<{ default: FC }>((resolve, reject) => {
    come = () => resolve({ default: () => content });
    fail = reject;
  });
  return { Part: lazyPart(() => code), come: () => come(), fail: (reason) => fail(reason) };
}

afterEach(() => {
  flushSync(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

describe('PartSuspense', () => {
  it('draws a part the moment its code comes, not 300 ms after its wait began', TIMED, async () => {
    const { Part, come } = partOnItsWay(<p id="part">In</p>);
    const container = mount(
      <PartSuspense fallback={<p id="wait">…</p>}>
        <Part />
      </PartSuspense>,
    );
    expect(container.querySelector('#wait')).not.toBeNull();

    come();

    expect(await timeUntil(container, '#part')).toBeLessThan(200);
    expect(container.querySelector('#wait')).toBeNull();
  });

  it('holds the place of a part at once, and shows its wait only once it has lasted', async () => {
    const { Part, come } = partOnItsWay(<p id="part">In</p>);
    const container = mount(
      <PartSuspense fallback={<p id="wait">…</p>}>
        <Part />
      </PartSuspense>,
    );

    expect(container.querySelector('#wait')?.closest('.invisible')).not.toBeNull();
    await vi.waitFor(() =>
      expect(container.querySelector('#wait')?.closest('.invisible')).toBeNull(),
    );
    come();
    await timeUntil(container, '#part');
  });

  it(
    'draws a part that waits for one of its own as soon as that one comes too',
    TIMED,
    async () => {
      const inner = partOnItsWay(<p id="inner">In</p>);
      const { Part, come } = partOnItsWay(<inner.Part />);
      const container = mount(
        <PartSuspense fallback={null}>
          <Part />
        </PartSuspense>,
      );
      come();
      await new Promise((resolve) => setTimeout(resolve, 20));
      inner.come();

      expect(await timeUntil(container, '#inner')).toBeLessThan(200);
    },
  );

  it('hands a part whose code cannot be fetched to the boundary around it', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const { Part, fail } = partOnItsWay(<p id="part">In</p>);
      const container = mount(
        <PartBoundary>
          <PartSuspense fallback={null}>
            <Part />
          </PartSuspense>
        </PartBoundary>,
      );
      fail(new TypeError('Failed to fetch dynamically imported module'));

      await timeUntil(container, '[data-testid="part-failed"]');
    } finally {
      quiet.mockRestore();
    }
  });
});
