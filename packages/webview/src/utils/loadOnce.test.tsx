import { Suspense } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import {
  lazyOnce,
  loadedNow,
  loadOnce,
  loadsSettled,
  onLoadSettled,
  useLoaded,
  type Thenable,
} from './loadOnce';

/** A part as its chunk answers it. */
const PART = { default: () => <div data-testid="the-part" /> };

describe('loadOnce', () => {
  it('runs its loader once, however many times the part is asked for', async () => {
    const load = vi.fn(() => Promise.resolve(PART));
    const once = loadOnce(load);

    await Promise.all([once(), once()]);
    await once();

    expect(load).toHaveBeenCalledTimes(1);
  });

  it('answers before it returns once the module is in', async () => {
    const once = loadOnce(() => Promise.resolve(PART));
    await once();

    let answered: unknown;
    once().then(
      (module) => {
        answered = module;
      },
      () => undefined,
    );

    // Called back within `then`, not a microtask later.
    expect(answered).toBe(PART);
  });

  it('runs a loader that failed again the next time the part is asked for', async () => {
    const load = vi
      .fn<() => Promise<typeof PART>>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module'))
      .mockResolvedValueOnce(PART);
    const once = loadOnce(load);

    await expect(once()).rejects.toThrow('Failed to fetch');
    await expect(once()).resolves.toBe(PART);
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe('loadedNow', () => {
  it('says a module is in once its load settled, and starts the load the first time', async () => {
    const load = vi.fn(() => Promise.resolve(PART));
    const once = loadOnce(load);

    expect(loadedNow(once)).toBe(false);
    expect(load).toHaveBeenCalledTimes(1);

    await once();
    expect(loadedNow(once)).toBe(true);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('says a load that failed is not in, with no rejection left unhandled', async () => {
    const once = loadOnce(() => Promise.reject(new TypeError('Failed to fetch')));

    expect(loadedNow(once)).toBe(false);
    await expect(once()).rejects.toThrow('Failed to fetch');
  });
});

describe('onLoadSettled', () => {
  it('calls for each load on its way that comes or fails, until it is stopped', async () => {
    let come: (part: typeof PART) => void = () => undefined;
    const coming = loadOnce(() => new Promise<typeof PART>((resolve) => (come = resolve)));
    let fail: (reason: Error) => void = () => undefined;
    const failing = loadOnce(() => new Promise<typeof PART>((_, reject) => (fail = reject)));
    const answers = [coming(), Promise.resolve(failing()).catch(() => undefined)];
    const told = vi.fn();
    const untold = vi.fn();
    onLoadSettled(told, loadsSettled());
    onLoadSettled(untold, loadsSettled())();
    expect(told).not.toHaveBeenCalled();

    come(PART);
    fail(new TypeError('Failed to fetch'));
    await Promise.all(answers);
    await Promise.resolve();

    expect(told).toHaveBeenCalledTimes(2);
    expect(untold).not.toHaveBeenCalled();
  });

  it('tells at once of a load that settled since the wait was drawn', async () => {
    const drawn = loadsSettled();
    await loadOnce(() => Promise.resolve(PART))();
    const told = vi.fn();

    onLoadSettled(told, drawn);

    expect(told).toHaveBeenCalledTimes(1);
  });
});

describe('useLoaded', () => {
  const Words: React.FC<{ load: () => Thenable<{ say: string }> }> = ({ load }) => (
    <p data-testid="words">{useLoaded(load)?.say ?? 'as it came'}</p>
  );
  const said = (): string | null => screen.getByTestId('words').textContent;

  it('draws without the module, then with it, and at once where it is in already', async () => {
    const once = loadOnce(() => Promise.resolve({ say: 'in words' }));
    const { unmount } = render(<Words load={once} />);
    expect(said()).toBe('as it came');
    expect(await screen.findByText('in words')).toBeDefined();
    unmount();

    render(<Words load={once} />);
    expect(said()).toBe('in words');
  });

  it('keeps drawing without a module that could not be fetched, which the next part asks for again', async () => {
    const load = vi
      .fn<() => Promise<{ say: string }>>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue({ say: 'in words' });
    const once = loadOnce(load);
    const { unmount } = render(<Words load={once} />);
    await expect(once()).rejects.toThrow('Failed to fetch');
    expect(said()).toBe('as it came');
    unmount();

    render(<Words load={once} />);
    expect(await screen.findByText('in words')).toBeDefined();
  });
});

describe('lazyOnce', () => {
  it('draws a part fetched ahead the first time it is asked for, without its fallback', async () => {
    const once = loadOnce(() => Promise.resolve(PART));
    const Part = lazyOnce(once);
    await once();

    render(
      <Suspense fallback={<div data-testid="waiting" />}>
        <Part />
      </Suspense>,
    );

    expect(screen.queryByTestId('waiting')).toBeNull();
    expect(screen.getByTestId('the-part')).toBeDefined();
  });

  it('draws its fallback while the part has not come, then the part', async () => {
    const Part = lazyOnce(loadOnce(() => Promise.resolve(PART)));

    render(
      <Suspense fallback={<div data-testid="waiting" />}>
        <Part />
      </Suspense>,
    );

    expect(screen.getByTestId('waiting')).toBeDefined();
    expect(await screen.findByTestId('the-part')).toBeDefined();
  });
});
