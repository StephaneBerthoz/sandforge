import React from 'react';
import { useTranslation } from 'react-i18next';

/** Props for {@link ListPricesLeftOutLine}. */
export interface ListPricesLeftOutLineProps {
  /** How many order products of the object went so; nothing is said of none. */
  lines: number | undefined;
  /** How many of its prices that use the standard price went at the target's; nothing is said of none. */
  prices?: number | undefined;
  /** Test id of the line; the one of the prices adds `-standard`. */
  testId: string;
  /** The element it renders as: a list item among the lines of a list. */
  as?: 'li' | 'p';
  className?: string;
}

/**
 * What a run writes, or its preview says it would, at an amount of the target
 * org and not at the one read, as Salesforce requires: the order products
 * without their list price, each taking that of the price it points to, and
 * the prices that use the standard price, each at the amount of that one.
 */
export const ListPricesLeftOutLine: React.FC<ListPricesLeftOutLineProps> = ({
  lines,
  prices,
  testId,
  as: Element = 'p',
  className,
}) => {
  const { t } = useTranslation();
  return (
    <>
      {lines ? (
        <Element className={className} data-testid={testId}>
          {t('runResults.listPricesLeftOut', { count: lines })}
        </Element>
      ) : null}
      {prices ? (
        <Element className={className} data-testid={`${testId}-standard`}>
          {t('runResults.pricesAtStandard', { count: prices })}
        </Element>
      ) : null}
    </>
  );
};
