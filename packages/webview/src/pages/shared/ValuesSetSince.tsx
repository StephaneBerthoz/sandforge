import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ForgeLookupsOwed } from '@sandforge/shared';

/** Props for {@link ValuesSetSince}. */
export interface ValuesSetSinceProps {
  /** The fields someone set, with the first records of each. */
  values: readonly ForgeLookupsOwed[] | undefined;
  /** Test id of the list; each line's is it, then its object and its field. */
  testId: string;
}

/**
 * The fields a run sets once its records are in — a lookup, a status, the
 * role of a contact — that someone set to another value while it went on. The
 * run left them, and none of its counts says so. Nothing when there are none.
 */
export const ValuesSetSince: React.FC<ValuesSetSinceProps> = ({ values, testId }) => {
  const { t } = useTranslation();
  if (!values || values.length === 0) return null;
  return (
    <div className="flex flex-col gap-0.5" role="status" data-testid={testId}>
      <span className="text-xs font-medium text-text-primary">
        {t('common.rowNote.valueSetByOthers')}
      </span>
      <ul className="flex flex-col gap-0.5">
        {values.map(({ objectApiName, field, count, recordIds }) => (
          <li
            key={`${objectApiName}.${field}`}
            className="text-[11px] text-text-secondary"
            data-testid={`${testId}-${objectApiName}-${field}`}
          >
            <span className="font-mono text-text-primary">{`${objectApiName}.${field}`}</span>
            {` — ${t('common.recordCount', { count })} (${recordIds.join(', ')}${count > recordIds.length ? '…' : ''})`}
          </li>
        ))}
      </ul>
    </div>
  );
};
