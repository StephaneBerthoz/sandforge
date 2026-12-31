import React from 'react';
import { withEnglish } from '../../../i18n/englishNamespaces';
import { lazyPart } from '../../../utils/loadOnce';
import { PartBoundary } from '../../../components/ui/PartBoundary';
import { PartSuspense } from '../../../components/ui/PartSuspense';
import type { RunRelationsProps } from './RunRelations';

/*
 * What a run linked, loaded once a run has linked something: the page's first
 * screen, held to the files it may fetch, draws none of it. It brings the
 * words of a run's results.
 */
const LoadedRunRelations = lazyPart(() =>
  withEnglish(() => import('./RunRelations'), ['common-rowNote', 'runResults-written'])().then(
    (module) => ({
      default: module.RunRelations,
    }),
  ),
);

/** The records a run linked rather than wrote, and what someone set in its own; nothing, and nothing fetched, for a run with neither. */
export const RunRelationsPart: React.FC<RunRelationsProps> = (props) =>
  props.directRelations === undefined &&
  props.linkedWithout.length === 0 &&
  props.valuesSetSince === undefined ? null : (
    <PartBoundary>
      <PartSuspense fallback={null}>
        <LoadedRunRelations {...props} />
      </PartSuspense>
    </PartBoundary>
  );
