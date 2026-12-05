import { use, useEffect, useState } from 'react';

/** The rules of pipeline steps, as stepRules.ts exports them. */
export type StepRules = typeof import('./stepRules');

/** The rules once loaded: the same module for every reader, from the first load on. */
let loaded: StepRules | undefined;

/** The one load, shared by every reader: a promise React can wait on, each time the same. */
let loading: Promise<StepRules> | undefined;

/**
 * Loads the rules of pipeline steps, once: each call answers the same
 * promise. A failure is kept, as React keeps a page's chunk that failed: the
 * way back is a new document (Reload panel), not a fetch tried again behind
 * a page that already said it failed.
 */
export function loadStepRules(): Promise<StepRules> {
  loading ??= import('./stepRules').then((module) => {
    loaded = module;
    return module;
  });
  return loading;
}

/** The rules if they are loaded, else undefined. */
export function loadedStepRules(): StepRules | undefined {
  return loaded;
}

/**
 * The rules, for a verdict that reads them. Each part of the page that gives
 * such a verdict waits for them first (`useStepRulesWhen`), or holds what it
 * shows until they are here (`useStepRules`): one read before that is a part
 * that waits for nothing, and would give a verdict without its rule.
 */
export function stepRules(): StepRules {
  if (loaded === undefined) {
    throw new Error(
      'The rules of pipeline steps were read before they were loaded: wait for them with useStepRulesWhen',
    );
  }
  return loaded;
}

/**
 * The rules once loaded, else undefined, for a part that holds what it shows
 * until they are: they are fetched once the page has painted, and the render
 * that follows has them. A failure to load them is thrown in that render, for
 * the page's boundary to say, rather than leave a part waiting for good.
 */
function useStepRules(): StepRules | undefined {
  const [rules, setRules] = useState(loadedStepRules);
  const [failure, setFailure] = useState<{ error: unknown }>();
  useEffect(() => {
    if (rules) return;
    let live = true;
    loadStepRules().then(
      (module) => {
        if (live) setRules(() => module);
      },
      (error: unknown) => {
        if (live) setFailure({ error });
      },
    );
    return () => {
      live = false;
    };
  }, [rules]);
  if (failure) throw failure.error;
  return rules ?? loadedStepRules();
}

/**
 * The rules once loaded, for a part whose verdict reads them when `needed`:
 * its render waits for them then, as a page waits for its chunk, so the
 * verdict comes with the steps it is of and never without its rule. Before
 * the page has painted, the page waits; after, the rules were fetched as it
 * painted, and a step that needs them comes from a click, an answer of the
 * extension or a list that held itself until they were here.
 */
export function useStepRulesWhen(needed: boolean): StepRules | undefined {
  const rules = useStepRules();
  if (needed && rules === undefined) return use(loadStepRules());
  return rules;
}

/**
 * Runs `then` with the rules: at once when they are loaded, else once they
 * are. For an answer of the extension the page reads outside a render (a
 * draft, an installed template, a run that failed); a failure to load is said
 * by the page's own reader (`useStepRules`), which shares the load.
 */
export function whenStepRules(then: (rules: StepRules) => void): void {
  if (loaded) {
    then(loaded);
    return;
  }
  loadStepRules().then(then, () => undefined);
}
