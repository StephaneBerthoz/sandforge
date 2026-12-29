import React from 'react';
import { withEnglish } from '../../../i18n/englishNamespaces';
import { lazyPart } from '../../../utils/loadOnce';
import { PartBoundary } from '../../../components/ui/PartBoundary';
import { PartSuspense } from '../../../components/ui/PartSuspense';
import type { NodeRefusalsProps } from './NodeRefusals';

/*
 * Why the target refused a node's records, loaded once it has refused one:
 * the page opens on a plan, and its first screen, held to the files it may
 * fetch, draws none of it. Its words are the page's.
 */
const LoadedRefusals = lazyPart(() =>
  withEnglish(() => import('./NodeRefusals'), [])().then((module) => ({
    default: module.NodeRefusals,
  })),
);

/** A list of the node's refusals, under its title; nothing, and nothing fetched, without one. */
export const NodeRefusalsPart: React.FC<
  Omit<NodeRefusalsProps, 'refusals'> & { refusals: NodeRefusalsProps['refusals'] | undefined }
> = ({ refusals = [], ...props }) =>
  refusals.length === 0 ? null : (
    <PartBoundary>
      <PartSuspense fallback={null}>
        <LoadedRefusals refusals={refusals} {...props} />
      </PartSuspense>
    </PartBoundary>
  );
