import React from 'react';
import { withEnglish } from '../../../i18n/englishNamespaces';
import { lazyPart } from '../../../utils/loadOnce';
import { PartBoundary } from '../../../components/ui/PartBoundary';
import { PartSuspense } from '../../../components/ui/PartSuspense';

/*
 * What an object of the run came to, loaded once its tab is opened: the
 * page's first screen, held to the files it may fetch, draws none of it. Its
 * words are the page's.
 */
const LoadedNodeDetail = lazyPart(() =>
  withEnglish(() => import('./NodeDetail'), [])().then((module) => ({
    default: module.NodeDetail,
  })),
);

/** The object picked on the graph, and what the run did of it. */
export const NodeDetailPart: React.FC = () => (
  <PartBoundary>
    <PartSuspense fallback={null}>
      <LoadedNodeDetail />
    </PartSuspense>
  </PartBoundary>
);
