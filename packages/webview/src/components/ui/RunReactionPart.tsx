import React from 'react';
import { withEnglish } from '../../i18n/englishNamespaces';
import { lazyPart } from '../../utils/loadOnce';
import { PartBoundary } from './PartBoundary';
import { PartSuspense } from './PartSuspense';
import type { RunReactionProps } from './RunReaction';

/*
 * What the org did because of a run, loaded with its English once a run's
 * results show: most panels never open one.
 */
const LoadedRunReaction = lazyPart(() =>
  withEnglish(() => import('./RunReaction'), ['runReaction'])().then((module) => ({
    default: module.RunReaction,
  })),
);

/** The button that counts what the org did in answer to a run, and what it found. */
export const RunReactionPart: React.FC<RunReactionProps> = (props) => (
  <PartBoundary>
    <PartSuspense fallback={null}>
      <LoadedRunReaction {...props} />
    </PartSuspense>
  </PartBoundary>
);
