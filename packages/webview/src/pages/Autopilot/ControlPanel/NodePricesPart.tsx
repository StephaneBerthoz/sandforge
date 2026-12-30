import React from 'react';
import { withEnglish } from '../../../i18n/englishNamespaces';
import { lazyPart } from '../../../utils/loadOnce';
import { PartBoundary } from '../../../components/ui/PartBoundary';
import { PartSuspense } from '../../../components/ui/PartSuspense';
import type { NodePricesProps } from './NodePrices';

/* Loaded once the write of a node says it, as why its records were refused is. */
const LoadedPrices = lazyPart(() =>
  withEnglish(() => import('./NodePrices'), [])().then((module) => ({
    default: module.NodePrices,
  })),
);

/** What became of a node's amounts and prices; nothing, and nothing fetched, while there is nothing to say. */
export const NodePricesPart: React.FC<NodePricesProps> = ({ node }) =>
  !node.currenciesReplaced?.length &&
  !node.pricesSettled?.length &&
  !node.listPricesLeftOut &&
  !node.pricesAtStandard ? null : (
    <PartBoundary>
      <PartSuspense fallback={null}>
        <LoadedPrices node={node} />
      </PartSuspense>
    </PartBoundary>
  );
