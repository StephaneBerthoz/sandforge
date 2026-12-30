import React from 'react';
import { useTranslation } from 'react-i18next';
import type { FrozenPricesStoodFor } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';

/** The rule by which one price was kept, or would be. */
const LEAD_KEYS = {
  preview: 'frozen.preview.pricesStoodFor',
  report: 'frozen.report.pricesStoodFor',
} as const;

/**
 * The prices a target of one currency does not take (`pricesStoodFor`): how
 * many, by which rule one was kept, the currencies left out and kept, and the
 * one the amounts kept in another are written as. Nothing when it takes all.
 */
export function FrozenPricesStoodForLines({
  prices = [],
  when,
}: {
  prices: readonly FrozenPricesStoodFor[] | undefined;
  /** In the preview of a load, or in its report. */
  when: keyof typeof LEAD_KEYS;
}): React.ReactElement | null {
  const { t } = useTranslation();
  if (prices.length === 0) return null;
  const listed = (codes: readonly string[]): string => [...new Set(codes)].join(', ');
  const from = listed(prices.flatMap((left) => left.leftOutIn));
  const target = prices.find((left) => left.writtenAs !== undefined)?.writtenAs;
  const unconverted = listed(
    prices.flatMap((left) => left.keptIn).filter((currency) => currency !== target),
  );
  return (
    <div
      className="text-[11px] text-status-warning"
      data-testid={`frozen-${when}-prices-stood-for`}
    >
      <p>
        {t(LEAD_KEYS[when], {
          objects: prices
            .map((left) => `${left.objectApiName} (${formatNumber(left.count)})`)
            .join(', '),
        })}
      </p>
      {from !== '' && (
        <p>
          {t('frozen.report.pricesCurrencies', {
            from,
            to: listed(prices.flatMap((left) => left.keptIn)),
          })}
        </p>
      )}
      {target !== undefined && unconverted !== '' && (
        <p>{t('frozen.report.pricesWrittenAs', { currencies: unconverted, target })}</p>
      )}
    </div>
  );
}
