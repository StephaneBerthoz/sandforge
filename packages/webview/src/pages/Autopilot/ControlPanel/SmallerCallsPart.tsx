import React from 'react';
import type { FrozenSmallerCalls } from '@sandforge/shared';
import { withEnglish } from '../../../i18n/englishNamespaces';
import { lazyPart } from '../../../utils/loadOnce';
import { PartBoundary } from '../../../components/ui/PartBoundary';
import { PartSuspense } from '../../../components/ui/PartSuspense';

/*
 * What a limit of the target cost a run, loaded once a run has met one: the
 * page's first screen, held to the files it may fetch, draws none of it. It
 * brings the words of a run's results.
 */
const LoadedSmallerCallsList = lazyPart(() =>
  withEnglish(() => import('../../shared/SmallerCallsList'), ['runResults-written'])().then(
    (module) => ({
      default: module.SmallerCallsList,
    }),
  ),
);

/** The calls of the run a limit of the target refused; nothing, and nothing fetched, when none was. */
export const SmallerCallsPart: React.FC<{ entries: readonly FrozenSmallerCalls[] }> = ({
  entries,
}) =>
  entries.length === 0 ? null : (
    <PartBoundary>
      <PartSuspense fallback={null}>
        <div className="px-4 py-2 border-b border-(--sf-border)">
          <LoadedSmallerCallsList entries={entries} testId="control-smaller-calls" />
        </div>
      </PartSuspense>
    </PartBoundary>
  );
