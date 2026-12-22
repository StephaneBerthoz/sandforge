import React from 'react';
import { useTranslation } from 'react-i18next';
import type { BackupObjectNotes } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';

/**
 * What a backup, or a set of slices, says of the rows it holds of each object
 * beside their count: the encrypted fields it did not keep, and the archived
 * tasks and events it holds.
 */
export const BackupNotes: React.FC<{
  /** The backup's id, or its set's: what its test ids end with. */
  id: string;
  objects: readonly BackupObjectNotes[];
}> = ({ id, objects }) => {
  const { t } = useTranslation();
  return (
    <>
      {objects.map((o) => (
        <React.Fragment key={o.objectApiName}>
          {/* Kept, a mask was written back over the real value by a restore. */}
          {(o.notKept ?? []).length > 0 && (
            <p
              className="mt-2 text-xs text-status-warning"
              data-testid={`backup-not-kept-${id}-${o.objectApiName}`}
            >
              {t('dataops.backupNotKeptEncrypted', {
                object: o.objectApiName,
                fields: (o.notKept ?? []).join(', '),
              })}
            </p>
          )}
          {(o.archived ?? 0) > 0 && (
            <p
              className="mt-2 text-xs text-text-secondary"
              data-testid={`backup-archived-${id}-${o.objectApiName}`}
            >
              {t('dataops.backupArchived', {
                object: o.objectApiName,
                n: formatNumber(o.archived ?? 0),
              })}
            </p>
          )}
        </React.Fragment>
      ))}
    </>
  );
};
