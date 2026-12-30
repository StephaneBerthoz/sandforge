import React from 'react';
import { withEnglish } from '../../../i18n/englishNamespaces';
import { lazyPart } from '../../../utils/loadOnce';
import { PartBoundary } from '../../../components/ui/PartBoundary';
import { PartSuspense } from '../../../components/ui/PartSuspense';
import type { ObjectsCutShortProps } from './ObjectsCutShort';

/*
 * What a run says of the objects cut short on their way, loaded once a run has
 * cut one: the page's first screen, held to the files it may fetch, draws none
 * of it. Its words are the page's.
 */
const LoadedObjectsCutShort = lazyPart(() =>
  withEnglish(() => import('./ObjectsCutShort'), [])().then((module) => ({
    default: module.ObjectsCutShort,
  })),
);

/** The objects a run went on without the rest of; nothing, and nothing fetched, when it wrote each to its end. */
export const ObjectsCutShortPart: React.FC<ObjectsCutShortProps> = (props) =>
  props.objects.length === 0 ? null : (
    <PartBoundary>
      <PartSuspense fallback={null}>
        <LoadedObjectsCutShort {...props} />
      </PartSuspense>
    </PartBoundary>
  );
