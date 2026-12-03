import React, { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CheckpointDeleteResponse, CheckpointListResponse } from '@sandforge/shared';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { Button } from '../../components/ui/Button';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { DeleteQuestion } from './DeleteQuestion';

/** Props for {@link CheckpointsBeforeErasure}. */
export interface CheckpointsBeforeErasureProps {
  /** The org a person's records were just erased from. */
  orgId: string;
}

/**
 * The checkpoints of an org kept on this machine once a person's records
 * were erased from it, and the offer to delete them, as the backups taken
 * before are offered (`BackupsBeforeErasure`): each was taken before the
 * erasure and holds the person's records, and a rewind to one brings them
 * back. A rewind to one is refused unless that is accepted; deleted, it can
 * no longer be.
 *
 * Says nothing when the org has no checkpoint on this machine.
 */
export const CheckpointsBeforeErasure: React.FC<CheckpointsBeforeErasureProps> = ({ orgId }) => {
  const { t } = useTranslation();
  const boxId = useId();
  const questionId = useId();
  const [confirming, setConfirming] = useState(false);
  const deleteButton = useRef<HTMLButtonElement>(null);

  const listed = useBridgeQuery<CheckpointListResponse['payload']>(
    'checkpoint:list',
    { orgId },
    { responseType: 'checkpoint:list:response', errorType: 'checkpoint:error' },
  );
  const deletion = useBridgeMutation<CheckpointDeleteResponse['payload']>('checkpoint:delete', {
    responseType: 'checkpoint:delete:response',
    errorType: 'checkpoint:error',
  });

  const deleted = deletion.data?.deleted;
  if (deleted) {
    return (
      <p
        className="text-xs text-text-secondary"
        role="status"
        data-testid="dsr-checkpoints-deleted"
      >
        {t('dataops.dsr.checkpointsDeleted', { count: deleted.length })}
      </p>
    );
  }
  const held = listed.data?.checkpoints ?? [];
  if (held.length === 0) return null;

  return (
    <div
      className="flex flex-col gap-2 rounded-sm border border-status-warning/40 bg-status-warning/10 px-3 py-2 text-xs text-text-primary"
      data-testid="dsr-checkpoints-before"
    >
      <p id={boxId}>{t('dataops.dsr.checkpointsBefore', { count: held.length })}</p>
      {deletion.error && (
        <ErrorBanner
          message={deletion.error}
          code={deletion.errorCode}
          data-testid="dsr-checkpoints-delete-error"
        />
      )}
      <div>
        <Button
          ref={deleteButton}
          variant="secondary"
          size="sm"
          onClick={() => setConfirming(true)}
          loading={deletion.loading}
          // It keeps the keyboard while the deletion it asked for runs.
          focusableWhenDisabled
          aria-describedby={boxId}
          data-testid="dsr-checkpoints-delete"
        >
          {t('dataops.dsr.deleteCheckpointsBefore', { count: held.length })}
        </Button>
      </div>
      {confirming && (
        <DeleteQuestion
          id={questionId}
          testId="dsr-checkpoints-delete"
          question={t('dataops.dsr.checkpointsDeleteConfirm', { count: held.length })}
          confirmLabel={t('dataops.dsr.deleteCheckpointsBefore', { count: held.length })}
          onConfirm={() => {
            setConfirming(false);
            deleteButton.current?.focus();
            deletion.mutate({ checkpointIds: held.map((entry) => entry.checkpointId) });
          }}
          onCancel={() => {
            setConfirming(false);
            deleteButton.current?.focus();
          }}
        />
      )}
    </div>
  );
};
