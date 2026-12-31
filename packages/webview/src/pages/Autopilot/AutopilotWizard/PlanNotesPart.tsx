import React from 'react';
import { withEnglish } from '../../../i18n/englishNamespaces';
import { lazyPart } from '../../../utils/loadOnce';
import { PartBoundary } from '../../../components/ui/PartBoundary';
import { PartSuspense } from '../../../components/ui/PartSuspense';
import type { PlanNotesProps } from './PlanNotes';

/*
 * The notes of a plan, loaded once a plan has one: the page's first screen,
 * held to the files it may fetch, draws none of them. Their words are the
 * page's.
 */
const LoadedPlanNotes = lazyPart(() =>
  withEnglish(() => import('./PlanNotes'), [])().then((module) => ({
    default: module.PlanNotes,
  })),
);

/** The notes of a plan; nothing, and nothing fetched, for a plan with none. */
export const PlanNotesPart: React.FC<PlanNotesProps> = (props) =>
  props.earlierCopies === null &&
  props.runsUnread === null &&
  props.picklists === null &&
  props.emailRelations === null ? null : (
    <PartBoundary>
      <PartSuspense fallback={null}>
        <LoadedPlanNotes {...props} />
      </PartSuspense>
    </PartBoundary>
  );
