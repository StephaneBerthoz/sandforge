import React from 'react';
import { useTranslation } from 'react-i18next';
import type { SyncMatchedOutcome } from '@sandforge/shared';

/** Props for {@link SyncMatchedOnlyLines}. */
export interface SyncMatchedOnlyLinesProps {
  /** What the run, or a simulation, found of each object it matches and never writes. */
  matched: readonly SyncMatchedOutcome[] | undefined;
  /** Test id of the list; each object's line adds its name. */
  testId: string;
}

/**
 * What a Sync run found in the target of the objects it matches and never
 * writes, as the results step, the history detail and a simulation say it:
 * the records the lookups of the others name, those found, and those whose
 * lookups went with the source's ids, by why. A simulation reads the same, so
 * one line serves both. Names and counts alone: no value.
 */
export const SyncMatchedOnlyLines: React.FC<SyncMatchedOnlyLinesProps> = ({ matched, testId }) => {
  const { t } = useTranslation();
  if (!matched || matched.length === 0) return null;
  return (
    <ul className="flex flex-col gap-0.5 text-xs" data-testid={testId}>
      {matched.map((object) => {
        const { objectApiName, matchKey, named, found } = object;
        const reasons = [
          ...(object.notFound > 0
            ? [t('sync.matchedOnly.notFound', { count: object.notFound })]
            : []),
          ...(object.ambiguous > 0
            ? [t('sync.matchKey.ambiguous', { count: object.ambiguous })]
            : []),
          ...(object.empty > 0 ? [t('sync.matchKey.empty', { count: object.empty })] : []),
        ];
        return (
          <li key={objectApiName} data-testid={`${testId}-${objectApiName}`}>
            <span className="text-text-primary">
              {t('sync.matchedOnly.line', {
                object: objectApiName,
                fields: matchKey.join(', '),
                count: named,
                found,
              })}
            </span>
            {reasons.length > 0 && (
              <span className="block text-status-warning">
                {t('sync.matchedOnly.left', { reasons: reasons.join(', ') })}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
};
