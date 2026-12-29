import React from 'react';
import { useTranslation } from 'react-i18next';

/** Props for {@link ListPricesLeftOutLine}. */
export interface ListPricesLeftOutLineProps {
  /** How many order products of the object went so; nothing is said of none. */
  lines: number | undefined;
  /** Test id of the line. */
  testId: string;
  /** The element it renders as: a list item among the lines of a list. */
  as?: 'li' | 'p';
  className?: string;
}

/**
 * The order products a run writes, or its preview says it would, without the
 * list price read from the source: Salesforce gives each the amount of the
 * price it points to, which the target org may hold at another.
 */
export const ListPricesLeftOutLine: React.FC<ListPricesLeftOutLineProps> = ({
  lines,
  testId,
  as: Element = 'p',
  className,
}) => {
  const { t } = useTranslation();
  if (!lines) return null;
  return (
    <Element className={className} data-testid={testId}>
      {t('runResults.listPricesLeftOut', { count: lines })}
    </Element>
  );
};
