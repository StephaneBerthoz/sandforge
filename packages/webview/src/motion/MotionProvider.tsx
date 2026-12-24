import React, { useCallback, useState } from 'react';
import { LazyMotion, MotionConfig } from 'framer-motion';

/**
 * Motion provider that wraps the app with LazyMotion for reduced bundle size.
 * `reducedMotion="user"` makes every framer-motion animation/transform honor
 * the OS-level prefers-reduced-motion setting globally.
 *
 * The engine is fetched after the first paint: parsed with the shell, it was
 * 75 kB of every page's. Until it comes, a part that fades in is drawn
 * transparent, and `LazyMotion` says nothing of an engine that never does:
 * Reports, DataOps and Automation stayed blank. So a load that failed is
 * thrown to the error boundary around this provider, as a page whose own file
 * did not come, which offers to reload the panel.
 */
export const MotionProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);
  const loadFeatures = useCallback(
    () =>
      import('./features')
        .then((module) => module.default)
        .catch((error: unknown) => {
          setFailure({ error });
          throw error;
        }),
    [],
  );
  if (failure) throw failure.error;
  return (
    <LazyMotion features={loadFeatures} strict>
      <MotionConfig reducedMotion="user">{children}</MotionConfig>
    </LazyMotion>
  );
};
