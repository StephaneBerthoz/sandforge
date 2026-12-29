import React from 'react';
import { useTranslation } from 'react-i18next';
import { formatNumber } from '../../utils/formatters';

/** What a masking says of the records created while it was under way, too late for it to mask them. */
export interface CreatedDuringRunSaid {
  /** Per object, those a run that kept no value left as they are. */
  objects: ReadonlyArray<{ objectApiName: string; records: number }>;
  /** The objects of which it could not tell whether there were any. */
  untold: readonly string[];
}

/** That of a masking's answer; none of a run in slices, whose own lines say it. */
export function readCreatedDuringRun(answer: Record<string, unknown> | null): CreatedDuringRunSaid {
  const objects: unknown[] = Array.isArray(answer?.objects) ? answer.objects : [];
  const untold: unknown[] = Array.isArray(answer?.lateNotCounted) ? answer.lateNotCounted : [];
  return {
    objects: objects.flatMap((object) => {
      if (typeof object !== 'object' || object === null) return [];
      const { objectApiName, createdDuring } = object as Record<string, unknown>;
      return typeof objectApiName === 'string' &&
        typeof createdDuring === 'number' &&
        createdDuring > 0
        ? [{ objectApiName, records: createdDuring }]
        : [];
    }),
    untold: untold.filter((name) => typeof name === 'string'),
  };
}

/**
 * The records created while the last masking was under way, too late for it to
 * mask them, counted by object, and what masks them; then the objects of which
 * it could not tell. The run ends partial for both. Those of a run that kept
 * the values first are said with its backup, which holds no copy of them.
 */
export const CreatedDuringRun: React.FC<{ said: CreatedDuringRunSaid }> = ({ said }) => {
  const { t } = useTranslation();
  const { objects, untold } = said;
  const count = objects.reduce((sum, object) => sum + object.records, 0);
  return (
    <>
      {count > 0 && (
        <p
          role="status"
          className="text-xs text-text-primary"
          data-testid="anonymize-created-during"
        >
          {t('dataops.snapshot.createdDuring', {
            count,
            formatted: formatNumber(count),
            objects: objects.map((o) => `${o.objectApiName} ${formatNumber(o.records)}`).join(', '),
          })}
        </p>
      )}
      {untold.length > 0 && (
        <p
          role="status"
          className="text-xs text-text-primary"
          data-testid="anonymize-created-untold"
        >
          {t('dataops.snapshot.createdUntold', { objects: untold.join(', ') })}
        </p>
      )}
    </>
  );
};
