import React from 'react';
import type { RunNotice } from '@sandforge/shared';
import { withEnglish } from '../../i18n/englishNamespaces';
import { lazyPart } from '../../utils/loadOnce';
import type { ActNotesProps } from './ActNotes';
import { PartBoundary } from './PartBoundary';
import { PartSuspense } from './PartSuspense';

/*
 * What an act noted beside its counts, loaded with its English once a result
 * holds some: most hold none, and no page draws them before it paints.
 */
const LoadedActNotes = lazyPart(() =>
  withEnglish(() => import('./ActNotes'), ['actNotes', 'common-rowNote', 'removalReasons'])().then(
    (module) => ({
      default: module.ActNotes,
    }),
  ),
);

/** Props for {@link ActNotesPart}. */
export interface ActNotesPartProps extends Omit<ActNotesProps, 'notices'> {
  notices: readonly RunNotice[] | undefined;
  /** The keys of those the page says in a place of its own. */
  saidAbove?: readonly string[];
}

/** The notes of an act; nothing for one that noted none, or none the page does not say already. */
export const ActNotesPart: React.FC<ActNotesPartProps> = ({
  notices = [],
  saidAbove = [],
  ...rest
}) => {
  const left = notices.filter(({ code }) => !saidAbove.includes(code));
  return left.length > 0 ? (
    <PartBoundary>
      <PartSuspense fallback={null}>
        <LoadedActNotes notices={left} {...rest} />
      </PartSuspense>
    </PartBoundary>
  ) : null;
};
