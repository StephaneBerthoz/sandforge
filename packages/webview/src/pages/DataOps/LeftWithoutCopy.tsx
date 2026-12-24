import React from 'react';
import { useTranslation } from 'react-i18next';
import { formatNumber } from '../../utils/formatters';

/** The records of one object a masking left as they are, its snapshot holding no copy of them. */
export interface LeftWithoutCopyObject {
  objectApiName: string;
  records: number;
}

/**
 * Those of a masking's answer, per object: none of a run in slices, which
 * masks from its slices' backups, nor of one that kept no value.
 */
export function readLeftWithoutCopy(
  answer: Record<string, unknown> | null,
): LeftWithoutCopyObject[] {
  const objects = answer?.objects;
  if (!Array.isArray(objects)) return [];
  return objects.flatMap((object: unknown) => {
    if (typeof object !== 'object' || object === null) return [];
    const { objectApiName, notInSnapshot } = object as Record<string, unknown>;
    return typeof objectApiName === 'string' &&
      typeof notInSnapshot === 'number' &&
      notInSnapshot > 0
      ? [{ objectApiName, records: notInSnapshot }]
      : [];
  });
}

/** Props for {@link LeftWithoutCopy}. */
export interface LeftWithoutCopyProps {
  objects: readonly LeftWithoutCopyObject[];
  /** What the run left could not be kept with its backup, whose verification says incomplete. */
  notKept?: boolean;
}

/**
 * The records the last masking left as they are because its backup holds no
 * copy of them, counted by object, and what masks them. The run ends partial
 * for them, and the line of the backup said only what it keeps. So does a run
 * that could not keep with its backup what it left, even when it left none.
 */
export const LeftWithoutCopy: React.FC<LeftWithoutCopyProps> = ({ objects, notKept = false }) => {
  const { t } = useTranslation();
  const count = objects.reduce((sum, object) => sum + object.records, 0);
  return (
    <>
      {count > 0 && (
        <p
          role="status"
          className="text-xs text-text-primary"
          data-testid="anonymize-left-without-copy"
        >
          {t('dataops.snapshot.notHeld', {
            count,
            formatted: formatNumber(count),
            objects: objects.map((o) => `${o.objectApiName} ${formatNumber(o.records)}`).join(', '),
          })}
        </p>
      )}
      {notKept && (
        <p
          role="status"
          className="text-xs text-text-primary"
          data-testid="anonymize-left-not-kept"
        >
          {t('dataops.snapshot.leftNotKept')}
        </p>
      )}
    </>
  );
};
