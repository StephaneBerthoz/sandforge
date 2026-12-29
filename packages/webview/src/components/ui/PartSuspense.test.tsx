import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FC, ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import '../../i18n';
import { holdForADay } from '../../test/reactHold';
import { lazyPart } from '../../utils/loadOnce';
import { PartBoundary } from './PartBoundary';
import { PartSuspense } from './PartSuspense';

/*
 * Rendered as the webview renders, outside act(), which lifts the 300 ms React
 * holds back the content of a boundary after its fallback was shown.
 */

let root: Root | undefined;
/** Gives React its clock back, once a test has put it back by a day. */
let letGo: (() => void) | undefined;

function mount(element: ReactElement): HTMLElement {
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() => root?.render(element));
  return container;
}

/** Wait until `selector` is in `container`: ten seconds is a part that never comes. */
async function comes(container: HTMLElement, selector: string): Promise<void> {
  await vi.waitFor(() => expect(container.querySelector(selector)).not.toBeNull(), {
    interval: 5,
    timeout: 10_000,
  });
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
  letGo?.();
  letGo = undefined;
  flushSync(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

describe('PartSuspense', () => {
  it('draws a part the moment its code comes, not 300 ms after its wait began', async () => {
    const { Part, come } = partOnItsWay(<p id="part">In</p>);
    const container = mount(
      <PartSuspense fallback={<p id="wait">…</p>}>
        <Part />
      </PartSuspense>,
    );
    expect(container.querySelector('#wait')).not.toBeNull();
    letGo = holdForADay();

    come();

    await comes(container, '#part');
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
    await vi.waitFor(
      () => expect(container.querySelector('#wait')?.closest('.invisible')).toBeNull(),
      { timeout: 10_000 },
    );
    come();
    await comes(container, '#part');
  });

  it('draws a part that waits for one of its own as soon as that one comes too', async () => {
    const inner = partOnItsWay(<p id="inner">In</p>);
    const drawn = vi.fn();
    const Outer: FC = () => {
      drawn();
      return <inner.Part />;
    };
    const { Part, come } = partOnItsWay(<Outer />);
    const container = mount(
      <PartSuspense fallback={null}>
        <Part />
      </PartSuspense>,
    );
    come();
    await vi.waitFor(() => expect(drawn).toHaveBeenCalled(), { interval: 5, timeout: 10_000 });
    letGo = holdForADay();
    inner.come();

    await comes(container, '#inner');
  });

  it('draws at once a part whose own part came before its wait could listen for it', async () => {
    // In as it is asked for, which is before the effects of that render have run.
    const Inner = lazyPart(() => Promise.resolve({ default: () => <p id="inner">In</p> }));
    const { Part, come } = partOnItsWay(<Inner />);
    const container = mount(
      <PartSuspense fallback={<p id="wait">…</p>}>
        <Part />
      </PartSuspense>,
    );
    expect(container.querySelector('#wait')).not.toBeNull();
    letGo = holdForADay();

    come();

    await comes(container, '#inner');
  });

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

      await comes(container, '[data-testid="part-failed"]');
    } finally {
      quiet.mockRestore();
    }
  });
});
