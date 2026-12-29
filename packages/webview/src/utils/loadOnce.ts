import { lazy, useEffect, useState, type ComponentType, type LazyExoticComponent } from 'react';

/** What React.lazy reads of a loader's answer: a `then` it hands its two callbacks. */
export interface Thenable<T> {
  then(onFulfilled: (value: T) => unknown, onRejected: (reason: unknown) => unknown): unknown;
}

/** The loads made by {@link loadOnce} whose module has not come yet. */
const onTheirWay = new Set<Promise<unknown>>();

/** How many of those loads have settled so far, come or failed. */
let settledSoFar = 0;

/**
 * `load`, run once for a part's `lazy` and for its preload alike, and answered
 * at once when its module is in.
 *
 * A preload that ran the loader itself left `lazy` to run it again the first
 * time the part was drawn: a promise of its own, which settles a microtask
 * later however long ago the chunk came. React drew the part's fallback for
 * that microtask, and showed the part no sooner than it reveals any content a
 * fallback stood for: Forge's execution step left an empty box in place of
 * the Review just left, and the panel, that much shorter, went back to its
 * top; the ribbon of the two orgs came some 100 milliseconds after Review,
 * and moved it 79 pixels down under the user's eyes. Once the module is in,
 * the loader answers with a thenable that calls back before it returns, which
 * `lazy` draws on the spot. A load that failed is run again the next time the
 * part is asked for.
 */
export function loadOnce<T>(load: () => Promise<T>): () => Thenable<T> {
  let loaded: { module: T } | undefined;
  let loading: Promise<T> | undefined;
  return () => {
    if (loaded) {
      const { module } = loaded;
      return { then: (onFulfilled) => onFulfilled(module) };
    }
    if (!loading) {
      const started = load().then(
        (module) => {
          onTheirWay.delete(started);
          settledSoFar += 1;
          loaded = { module };
          return module;
        },
        (error: unknown) => {
          onTheirWay.delete(started);
          settledSoFar += 1;
          loading = undefined;
          throw error;
        },
      );
      onTheirWay.add(started);
      loading = started;
    }
    return loading;
  };
}

/**
 * Whether the module of a loader made by {@link loadOnce} is in, which its
 * answer says by calling back before it returns. Starts the load when none
 * is running.
 */
export function loadedNow(load: () => Thenable<unknown>): boolean {
  return moduleNow(load) !== undefined;
}

/** What a loader made by {@link loadOnce} answers at once: its module, or nothing yet. */
function moduleNow<T>(load: () => Thenable<T>): T | undefined {
  let module: T | undefined;
  load().then(
    (loaded) => {
      module = loaded;
    },
    () => undefined,
  );
  return module;
}

/**
 * The module of a loader made by {@link loadOnce}, for a part that draws
 * without it until it is in, then with it: a text in the words it has, then in
 * those the module brings. Nothing until then, and when it could not be
 * fetched, which the next part that asks for it tries again.
 */
export function useLoaded<T extends object>(load: () => Thenable<T>): T | undefined {
  const [module, setModule] = useState(() => moduleNow(load));
  const waiting = module === undefined;
  useEffect(() => {
    if (!waiting) return undefined;
    let drawn = true;
    load().then(
      (loaded) => {
        if (drawn) setModule(loaded);
      },
      () => undefined,
    );
    return () => {
      drawn = false;
    };
  }, [load, waiting]);
  return module;
}

/** How many loads have settled so far: what a wait reads as it is drawn, for {@link onLoadSettled}. */
export function loadsSettled(): number {
  return settledSoFar;
}

/**
 * Calls `call` each time one of the loads now on their way has settled, come
 * or failed: what waits for a part's code draws the part then
 * (`PartSuspense`). `since` is what {@link loadsSettled} answered as the wait
 * was drawn: a load settled between that and this call is told at once, for
 * nothing would tell of it later. The returned function stops the calls.
 */
export function onLoadSettled(call: () => void, since: number): () => void {
  let current = true;
  const settled = (): void => {
    if (current) call();
  };
  if (settledSoFar !== since) call();
  for (const load of onTheirWay) load.then(settled, settled);
  return () => {
    current = false;
  };
}

/**
 * React.lazy as React takes it: from a loader that answers a promise "or
 * another thenable", which its types narrow to a promise. For a loader made
 * by {@link loadOnce}.
 */
export const lazyOnce = lazy as <P extends object>(
  load: () => Thenable<{ default: ComponentType<P> }>,
) => LazyExoticComponent<ComponentType<P>>;

/**
 * React.lazy for a part of a page in a chunk of its own, drawn inside a
 * `PartSuspense`, which hears of its load by {@link loadOnce}.
 */
export const lazyPart: typeof lazy = (load) => lazy(loadOnce(load) as unknown as typeof load);
