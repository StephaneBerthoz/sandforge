import React from 'react';
import type { AutopilotNode } from '@sandforge/shared';
import { ForgeCurrenciesResult } from '../../Forge/ForgeCurrenciesResult';
import { PriceCurrenciesResult } from '../../Forge/PriceCurrenciesResult';
import { ListPricesLeftOutLine } from '../../shared/ListPricesLeftOutLine';

/** Props for {@link NodePrices}. */
export interface NodePricesProps {
  /** What the write of the node's records said of their amounts and prices. */
  node: Pick<
    AutopilotNode,
    'currenciesReplaced' | 'pricesSettled' | 'listPricesLeftOut' | 'pricesAtStandard'
  >;
}

/** What became of the amounts and of the prices of a node's records, once they are written. */
export const NodePrices: React.FC<NodePricesProps> = ({
  node: { currenciesReplaced = [], pricesSettled = [], listPricesLeftOut, pricesAtStandard },
}) => (
  <>
    {/* The records written in another currency, said as Forge's results say them. */}
    {currenciesReplaced.length > 0 && <ForgeCurrenciesResult entries={currenciesReplaced} />}

    {/* The prices read in a currency the target lacks, and how each went. */}
    {pricesSettled.length > 0 && <PriceCurrenciesResult entries={pricesSettled} />}

    {/* The order products and the prices that take an amount of the target's. */}
    <ListPricesLeftOutLine
      lines={listPricesLeftOut}
      prices={pricesAtStandard}
      testId="node-list-prices-left-out"
      className="text-xs text-text-secondary"
    />
  </>
);
