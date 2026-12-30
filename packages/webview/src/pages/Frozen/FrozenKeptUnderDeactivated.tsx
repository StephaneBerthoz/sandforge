import React from 'react';
import { useTranslation } from 'react-i18next';
import type { FrozenOthersUnderKept } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';

/** Props for {@link FrozenKeptUnderDeactivated}. */
export interface FrozenKeptUnderDeactivatedProps {
  /** Per object, the records the reload keeps beside the ones it inserts. */
  kept?: Readonly<Record<string, number>> | undefined;
  /** What hangs from those that no load of the sas wrote. */
  others?: FrozenOthersUnderKept | undefined;
  /** Test id of the first line. */
  testId: string;
}

const named = (counts: Readonly<Record<string, number>>): string =>
  Object.entries(counts)
    .map(([objectApiName, records]) => `${objectApiName} (${formatNumber(records)})`)
    .join(', ');

/**
 * The records a reload keeps in place, as records of an object it deactivates
 * hang from them, and whose those are: a contact someone made and deactivated
 * by hand read as one an earlier reload had. Renders nothing when it keeps none.
 */
export const FrozenKeptUnderDeactivated: React.FC<FrozenKeptUnderDeactivatedProps> = ({
  kept = {},
  others,
  testId,
}) => {
  const { t } = useTranslation();
  if (Object.keys(kept).length === 0) return null;
  const someones = named(others?.someones ?? {});
  const untold = named(others?.untold ?? {});
  return (
    <>
      <p className="text-[11px] text-text-secondary" data-testid={testId}>
        {t('frozen.report.purge.keptUnderDeactivated', { objects: named(kept) })}
      </p>
      {someones !== '' && (
        <p className="text-[11px] text-text-secondary" data-testid={`${testId}-someones`}>
          {t('frozen.report.purge.someonesUnderKept', { objects: someones })}
        </p>
      )}
      {untold !== '' && (
        <p className="text-[11px] text-text-secondary" data-testid={`${testId}-untold`}>
          {t('frozen.report.purge.untoldUnderKept', { objects: untold })}
        </p>
      )}
    </>
  );
};
