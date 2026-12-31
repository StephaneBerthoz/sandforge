import React from 'react';
import { useTranslation } from 'react-i18next';
import type { RealTimePublishingObject, SyncGoneAlong, UIConflict } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';
import { listWords } from '../../utils/listWords';
import { withColon } from '../../i18n/typography';

/** Props of {@link ObjectsGoingAlong}. */
export interface ObjectsGoingAlongProps {
  /** An object the session is let delete records of, as the host offers it. */
  object: RealTimePublishingObject;
}

/**
 * What the target deletes along with a record of an object, by object, said
 * beneath the box that lets a session delete, before it starts: the counts are
 * the records', which nobody knows yet.
 */
export const ObjectsGoingAlong: React.FC<ObjectsGoingAlongProps> = ({ object }) => {
  const { t } = useTranslation();
  const { objectApiName, goesAlong = [], goesAlongUnread: reason } = object;
  if (goesAlong.length === 0 && reason === undefined) return null;
  return (
    <p
      className="basis-full text-text-secondary wrap-anywhere"
      data-testid={`cdc-goes-along-${objectApiName}`}
    >
      {reason === undefined
        ? t('sync.realtime.goesAlong', {
            object: objectApiName,
            objects: listWords(goesAlong, t),
          })
        : t('sync.realtime.goesAlongUnread', { object: objectApiName, reason })}
    </p>
  );
};

/** Props of {@link RecordsGoingAlong}. */
export interface RecordsGoingAlongProps {
  /** The deletions held for a decision, one or all of them. */
  deletions: ReadonlyArray<Pick<UIConflict, 'goesAlong' | 'goesAlongUnread'>>;
}

const counted = (along: readonly SyncGoneAlong[]): string =>
  along
    .map(({ objectApiName, records }) => `${withColon(objectApiName)} ${formatNumber(records)}`)
    .join(', ');

/**
 * What the target would delete along with the records of held deletions, in the
 * question that sends them: counted for one, and by object for several, two of
 * which may have a record in common.
 */
export const RecordsGoingAlong: React.FC<RecordsGoingAlongProps> = ({ deletions }) => {
  const { t } = useTranslation();
  const along = deletions.flatMap(({ goesAlong = [] }) => goesAlong);
  const reason = deletions.find(({ goesAlongUnread }) => goesAlongUnread)?.goesAlongUnread;
  if (along.length === 0 && reason === undefined) return null;
  const objects = [...new Set(along.map(({ objectApiName }) => objectApiName))].sort();
  return (
    <div className="flex flex-col gap-1 text-xs" data-testid="held-goes-along">
      {along.length > 0 && (
        <p>
          {deletions.length === 1
            ? t('sync.conflictResolution.goesAlong', { along: counted(along) })
            : t('sync.conflictResolution.goesAlongAll', { objects: listWords(objects, t) })}
        </p>
      )}
      {reason !== undefined && <p>{t('sync.conflictResolution.goesAlongUnread', { reason })}</p>}
    </div>
  );
};
