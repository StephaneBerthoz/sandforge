import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { holdForADay } from './test/reactHold';
import './i18n';

/*
 * Rendered as the webview renders, outside act(): React holds back the
 * content of a Suspense boundary until 300 ms after its fallback was shown,
 * and act() lifts that hold, which is how a page waited 300 ms with its code
 * already there and no test saw it.
 */

/** Help's chunk, which comes when the test lets it. */
const help = vi.hoisted(() => {
  let release: () => void = () => undefined;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { ready, release: () => release() };
});

vi.mock('./pages/Help/HelpPage', async () => {
  await help.ready;
  return { HelpPage: () => <div data-testid="page-help">Help</div> };
});
vi.mock('./pages/Monitor/MonitorPage', () => ({
  MonitorPage: () => <div data-testid="page-monitor">Monitor</div>,
}));
vi.mock('./pages/Settings/SettingsPage', () => {
  throw new TypeError('Failed to fetch dynamically imported module');
});
// A page of its own for the test that counts: React keeps a page failed.
vi.mock('./pages/Compare/ComparePage', () => {
  throw new TypeError('Failed to fetch dynamically imported module');
});

/** How often a page's code was asked for: once per call of the loader `withEnglish` makes. */
const asked = vi.hoisted(() => ({ count: 0 }));
vi.mock('./i18n/englishNamespaces', async (original) => {
  const real = await original<typeof import('./i18n/englishNamespaces')>();
  return {
    ...real,
    withEnglish: ((load, english) => {
      const run = real.withEnglish(load, english);
      return () => {
        asked.count += 1;
        return run();
      };
    }) as typeof real.withEnglish,
  };
});

import { PanelRouter, preloadPage } from './PanelRouter';

/** Wait until `selector` is in `container`: ten seconds is a page that never comes. */
async function comes(container: HTMLElement, selector: string): Promise<void> {
  await vi.waitFor(() => expect(container.querySelector(selector)).not.toBeNull(), {
    interval: 5,
    timeout: 10_000,
  });
}

let root: Root | undefined;
/** Gives React its clock back, once a test has put it back by a day. */
let letGo: (() => void) | undefined;

function mount(element: React.ReactElement): HTMLElement {
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() => root?.render(element));
  return container;
}

afterEach(() => {
  letGo?.();
  letGo = undefined;
  flushSync(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

describe('PanelRouter, a page shown as soon as it is in', () => {
  it('paints a page the moment its chunk comes, not 300 ms after its wait was shown', async () => {
    const container = mount(<PanelRouter moduleId="help" />);
    await comes(container, '[data-testid="panel-loading"]');
    letGo = holdForADay();

    help.release();

    // A page drawn from its own loading state is drawn the moment it is in; one
    // left to React's hold would not come.
    await comes(container, '[data-testid="page-help"]');
    expect(container.querySelector('[data-testid="panel-loading"]')).toBeNull();
  });

  it('draws a page loaded ahead on its first render, never its wait', async () => {
    await preloadPage('monitor');

    const container = mount(<PanelRouter moduleId="monitor" />);

    expect(container.querySelector('[data-testid="page-monitor"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="panel-loading"]')).toBeNull();
  });

  it('takes a page whose chunk fails to load to the error boundary', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await expect(preloadPage('settings')).resolves.toBeUndefined();

      const container = mount(
        <ErrorBoundary>
          <PanelRouter moduleId="settings" />
        </ErrorBoundary>,
      );

      await comes(container, '[data-testid="error-boundary"]');
      expect(container.querySelector('[data-testid="panel-loading"]')).toBeNull();
    } finally {
      quiet.mockRestore();
    }
  });

  it('asks once for a page whose chunk fails to load, then says so', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    asked.count = 0;
    try {
      const container = mount(
        <ErrorBoundary>
          <PanelRouter moduleId="compare" />
        </ErrorBoundary>,
      );

      await comes(container, '[data-testid="error-boundary"]');
      expect(asked.count).toBe(1);
    } finally {
      quiet.mockRestore();
    }
  });

  it('loads nothing ahead for a route the panel has not', async () => {
    await expect(preloadPage('no-such-page')).resolves.toBeUndefined();
  });
});
