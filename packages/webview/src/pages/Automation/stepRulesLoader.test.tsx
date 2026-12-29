import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { Component, Suspense, type ReactNode } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';

type Loader = typeof import('./stepRulesLoader');

/** A promise, and the hands that settle it. */
function deferred(): {
  promise: Promise<void>;
  release: () => void;
  fail: (error: unknown) => void;
} {
  let release!: () => void;
  let fail!: (error: unknown) => void;
  const promise = new Promise<void>((resolve, reject) => {
    release = resolve;
    fail = reject;
  });
  return { promise, release, fail };
}

/** When the rules of the panel under test arrive. */
let arrival = deferred();

/** The loader as a panel opened anew has it, its rules arriving when `arrival` settles. */
async function freshLoader(): Promise<Loader> {
  vi.resetModules();
  arrival = deferred();
  vi.doMock('./stepRules', async () => {
    await arrival.promise;
    return vi.importActual<typeof import('./stepRules')>('./stepRules');
  });
  return import('./stepRulesLoader');
}

afterEach(() => {
  vi.doUnmock('./stepRules');
});

/**
 * Renders `ui` in an awaited act: a render that waits for the rules goes on
 * once they arrive only from an act that was awaited.
 */
async function show(ui: React.ReactElement): Promise<void> {
  await act(async () => {
    render(ui);
  });
}

/** A part whose verdict reads the rules when `needed`. */
function probe(loader: Loader): React.FC<{ needed: boolean }> {
  return function Probe({ needed }) {
    const rules = loader.useStepRulesWhen(needed);
    return <p data-testid="probe">{rules ? 'with the rules' : 'without them'}</p>;
  };
}

/** What a page's boundary says of a render that threw. */
class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }
  render(): ReactNode {
    return this.state.error ? (
      <p data-testid="failed">{this.state.error.message}</p>
    ) : (
      this.props.children
    );
  }
}

describe('stepRulesLoader', () => {
  it('loads the rules once, the same for every reader, and gives none before they are here', async () => {
    const loader = await freshLoader();
    expect(loader.loadedStepRules()).toBeUndefined();
    expect(() => loader.stepRules()).toThrow(/read before they were loaded/);

    const first = loader.loadStepRules();
    expect(loader.loadStepRules()).toBe(first);
    arrival.release();
    const rules = await first;

    expect(loader.loadedStepRules()).toBe(rules);
    expect(loader.stepRules()).toBe(rules);
    expect(rules.isRetiredPipelineStepType('loop')).toBe(true);
  });

  it('holds a part whose verdict reads the rules until they are here, and only it', async () => {
    const loader = await freshLoader();
    const Probe = probe(loader);
    await show(
      <Suspense fallback={<p data-testid="waiting" />}>
        <Probe needed />
      </Suspense>,
    );
    expect(screen.getByTestId('waiting')).toBeDefined();
    expect(screen.queryByTestId('probe')).toBeNull();

    await act(async () => {
      arrival.release();
      await loader.loadStepRules();
    });
    expect((await screen.findByTestId('probe')).textContent).toBe('with the rules');
  });

  it('renders a part that reads no rule without them, and fetches them once it has', async () => {
    const loader = await freshLoader();
    const Probe = probe(loader);
    await show(
      <Suspense fallback={<p data-testid="waiting" />}>
        <Probe needed={false} />
      </Suspense>,
    );
    expect(screen.queryByTestId('waiting')).toBeNull();
    expect(screen.getByTestId('probe').textContent).toBe('without them');

    await act(async () => {
      arrival.release();
      await loader.loadStepRules();
    });
    await waitFor(() => expect(screen.getByTestId('probe').textContent).toBe('with the rules'));
  });

  it('says a failure to load the rules in the render, for the page’s boundary, rather than wait for good', async () => {
    // The crash is meant: React's own words on it are left out of the output.
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const loader = await freshLoader();
    const Probe = probe(loader);
    await show(
      <Boundary>
        <Suspense fallback={<p data-testid="waiting" />}>
          <Probe needed={false} />
        </Suspense>
      </Boundary>,
    );
    let reason: unknown;
    await act(async () => {
      arrival.fail(new TypeError('Failed to fetch dynamically imported module'));
      reason = await loader.loadStepRules().catch((error: unknown) => error);
    });
    expect(reason).toBeInstanceOf(Error);
    expect((await screen.findByTestId('failed')).textContent).toBe((reason as Error).message);
    expect(screen.queryByTestId('probe')).toBeNull();
    quiet.mockRestore();
  });

  it('reads an answer of the extension at once with the rules here, and once they are otherwise', async () => {
    const loader = await freshLoader();
    const read: string[] = [];
    loader.whenStepRules((rules) => read.push(`late ${String(rules.isPipelineStepType('sync'))}`));
    expect(read).toEqual([]);

    arrival.release();
    await loader.loadStepRules();
    await Promise.resolve();
    expect(read).toEqual(['late true']);

    loader.whenStepRules(() => read.push('at once'));
    expect(read).toEqual(['late true', 'at once']);
  });
});
