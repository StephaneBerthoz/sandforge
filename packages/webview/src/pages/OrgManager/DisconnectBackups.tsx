import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  BackupSetSummary,
  BackupSummary,
  CheckpointListResponse,
  MaskingWaiting,
} from '@sandforge/shared';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { listWords } from '../../utils/listWords';

/**
 * Where a list of what an org keeps on this machine stands as a
 * disconnection is asked: still read, listed, or unread — failed or timed
 * out. The question holds its button while one is read, and asks for the
 * org's name when one is unread: a click before the boxes came forgot the
 * org without asking whether its backups and checkpoints, in clear, went
 * with it, and no page lists them once it is gone.
 */
export type KeptListing = 'reading' | 'listed' | 'unread';

/** Where a list stands, from its query. */
function listingOf(query: { data: unknown; error: string | null }): KeptListing {
  if (query.error !== null) return 'unread';
  return query.data === null ? 'reading' : 'listed';
}

/** Tell `onListing` where the list stands, each time that changes. */
function useReportListing(
  query: { data: unknown; error: string | null },
  onListing: (listing: KeptListing) => void,
): KeptListing {
  const listing = listingOf(query);
  useEffect(() => onListing(listing), [listing, onListing]);
  return listing;
}

/**
 * Where a list stands for the disconnection asked `asking`, and the callback
 * its part reports through. The dialog plays its way out with the parts of
 * the question before still drawn: what they report is of another
 * disconnection, under another number, and is not read. Until the part of
 * this one reports, the list is read.
 *
 * @param asking - The number of the disconnection asked now.
 */
export function useKeptListing(asking: number): [KeptListing, (listing: KeptListing) => void] {
  const [reported, setReported] = useState<{ asking: number; listing: KeptListing } | null>(null);
  const report = useCallback(
    (listing: KeptListing) =>
      setReported((prev) =>
        prev?.asking === asking && prev.listing === listing ? prev : { asking, listing },
      ),
    [asking],
  );
  return [reported?.asking === asking ? reported.listing : 'reading', report];
}

/** Whether an org's backups go with it. */
export interface BackupsGoing {
  going: boolean;
  /** They go although a masking that stopped reads one of them to go on: its own box was ticked. */
  acceptWaitingMasking?: true;
  /** Why they cannot go as ticked: that box is not, or a masking still writes to them. */
  held?: 'awaited' | 'writing';
}

/** The answer a disconnection opens on: its backups stay. */
export const BACKUPS_STAY: BackupsGoing = { going: false };

/** Props for {@link DisconnectBackups}. */
export interface DisconnectBackupsProps {
  /** The org about to be disconnected. */
  orgId: string;
  /** Whether its backups go with it. */
  going: BackupsGoing;
  onChange: (going: BackupsGoing) => void;
  /** Where the list of its backups stands: the question holds or asks by it. */
  onListing: (listing: KeptListing) => void;
}

/**
 * The question a disconnection asks about the org's DataOps backups kept on
 * this machine: whether they go with it. Each holds the records' values in
 * clear, and they outlived the org, which no page lists any more once it is
 * forgotten. Asked only when the org has some; off unless ticked, as a backup
 * is the user's way back. One that a masking which stopped reads to go on goes
 * once a second box accepts that, which the deletion is refused without.
 */
export const DisconnectBackups: React.FC<DisconnectBackupsProps> = ({
  orgId,
  going,
  onChange,
  onListing,
}) => {
  const { t } = useTranslation();
  const listed = useBridgeQuery<{ backups: BackupSummary[]; sets?: BackupSetSummary[] }>(
    'backup:list',
    { orgId },
    { responseType: 'backup:list:result', errorType: 'dataops:error' },
  );
  const listing = useReportListing(listed, onListing);
  if (listing === 'unread') {
    return (
      <p
        role="status"
        className="text-xs text-text-secondary"
        data-testid="disconnect-backups-unread"
      >
        {t('orgManager.disconnect.backupsUnread')}
      </p>
    );
  }
  // The backups in slices go with the others: an org with nothing else was asked nothing.
  const kept = [...(listed.data?.backups ?? []), ...(listed.data?.sets ?? [])];
  const count = kept.length;
  if (count === 0) return null;
  const maskings = kept.flatMap(({ awaitedBy }) => awaitedBy ?? []);
  const writing = maskings.some((one) => one.goesOn);
  const asked: BackupsGoing =
    maskings.length === 0
      ? { going: true }
      : { going: true, held: writing ? 'writing' : 'awaited' };
  return (
    <>
      <label className="flex items-start gap-2 text-xs text-text-primary">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={going.going}
          onChange={(e) => onChange(e.target.checked ? asked : BACKUPS_STAY)}
          data-testid="disconnect-delete-backups"
        />
        <span>{t('org.disconnectDeleteBackups', { count })}</span>
      </label>
      {going.going && maskings.length > 0 && !writing && (
        <DisconnectAwaited
          maskings={maskings}
          accepted={going.acceptWaitingMasking === true}
          onAccept={(accepted) =>
            onChange(accepted ? { going: true, acceptWaitingMasking: true } : asked)
          }
        />
      )}
    </>
  );
};

/** What the deletion costs the maskings that stopped, and the box that accepts it. */
const DisconnectAwaited: React.FC<{
  maskings: readonly MaskingWaiting[];
  accepted: boolean;
  onAccept: (accepted: boolean) => void;
}> = ({ maskings, accepted, onAccept }) => {
  const { t } = useTranslation();
  const objects =
    listWords([...new Set(maskings.flatMap((one) => one.objects))], t) ||
    t('common.masking.someObjects');
  return (
    <div className="flex flex-col gap-1.5 pl-5" data-testid="disconnect-awaited">
      <p className="text-xs text-status-warning">
        {t('orgManager.disconnect.awaited', { count: maskings.length, objects })}
      </p>
      <label className="flex items-start gap-2 text-xs text-text-primary">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={accepted}
          onChange={(e) => onAccept(e.target.checked)}
          data-testid="disconnect-accept-awaited"
        />
        <span>{t('orgManager.disconnect.awaitedAccept')}</span>
      </label>
    </div>
  );
};

/** Props for {@link DisconnectCheckpoints}. */
export interface DisconnectCheckpointsProps {
  /** The org about to be disconnected. */
  orgId: string;
  /** The checkpoints that go with it: none until ticked. */
  checked: readonly string[];
  /** Ticked: every checkpoint of the org listed; unticked: none. */
  onChange: (checkpointIds: string[]) => void;
  /** Where the list of its checkpoints stands: the question holds or asks by it. */
  onListing: (listing: KeptListing) => void;
}

/**
 * The same question of the org's checkpoints kept on this machine, which the
 * Checkpoints page lists only for an org that is connected: whether they go
 * with it, and the Undo of their rewinds with them. Each holds the records'
 * values in clear. Asked only when the org has some; off unless ticked, as a
 * checkpoint is the way back to a state of the org. The ids are those the
 * store lists for the org, all of them — those of the org before a refresh
 * among them.
 */
export const DisconnectCheckpoints: React.FC<DisconnectCheckpointsProps> = ({
  orgId,
  checked,
  onChange,
  onListing,
}) => {
  const { t } = useTranslation();
  const listed = useBridgeQuery<CheckpointListResponse['payload']>('checkpoint:list', { orgId });
  const listing = useReportListing(listed, onListing);
  if (listing === 'unread') {
    return (
      <p
        role="status"
        className="text-xs text-text-secondary"
        data-testid="disconnect-checkpoints-unread"
      >
        {t('orgManager.disconnect.checkpointsUnread')}
      </p>
    );
  }
  const ids = (listed.data?.checkpoints ?? []).map((entry) => entry.checkpointId);
  const count = ids.length;
  if (count === 0) return null;
  return (
    <label className="flex items-start gap-2 text-xs text-text-primary">
      <input
        type="checkbox"
        className="mt-0.5"
        checked={checked.length > 0}
        onChange={(e) => onChange(e.target.checked ? ids : [])}
        data-testid="disconnect-delete-checkpoints"
      />
      <span>{t('org.disconnectDeleteCheckpoints', { count })}</span>
    </label>
  );
};
