import React from 'react';
import { useTranslation } from 'react-i18next';
import type { BackupObjectNotes } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';
import { reasonInPassing } from './dataOpsRefusal';

/**
 * What a backup, or a set of slices, says of the rows it holds of each object
 * beside their count: the encrypted fields and the files' content it did not
 * keep, the fields a restore of it leaves as the org holds them, and the
 * archived tasks and events it holds.
 */
export const BackupNotes: React.FC<{
  /** The backup's id, or its set's: what its test ids end with. */
  id: string;
  objects: readonly BackupObjectNotes[];
}> = ({ id, objects }) => {
  const { t } = useTranslation();
  return (
    <>
      {objects.map((o) => {
        const files = o.fileContents ?? [];
        const encrypted = (o.notKept ?? []).filter((field) => !files.includes(field));
        return (
          <React.Fragment key={o.objectApiName}>
            {/* Kept, a mask was written back over the real value by a restore. */}
            {encrypted.length > 0 && (
              <p
                className="mt-2 text-xs text-status-warning"
                data-testid={`backup-not-kept-${id}-${o.objectApiName}`}
              >
                {o.encryptedUnread === undefined
                  ? t('dataops.backupNotKeptEncrypted', {
                      object: o.objectApiName,
                      fields: encrypted.join(', '),
                    })
                  : t('dataops.backupNotKeptEncryptedUnread', {
                      object: o.objectApiName,
                      fields: encrypted.join(', '),
                      reason: reasonInPassing(o.encryptedUnread, t),
                    })}
              </p>
            )}
            {/* Kept, the address of a file was written back as its content. */}
            {files.length > 0 && (
              <p
                className="mt-2 text-xs text-status-warning"
                data-testid={`backup-files-not-kept-${id}-${o.objectApiName}`}
              >
                {t('dataops.backupNotKeptFiles', {
                  object: o.objectApiName,
                  fields: files.join(', '),
                })}
              </p>
            )}
            {(o.notWritable ?? []).length > 0 && (
              <p
                className="mt-2 text-xs text-text-secondary"
                data-testid={`backup-not-writable-${id}-${o.objectApiName}`}
              >
                {t('dataops.backupNotWritable', {
                  object: o.objectApiName,
                  fields: (o.notWritable ?? []).join(', '),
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
        );
      })}
    </>
  );
};
