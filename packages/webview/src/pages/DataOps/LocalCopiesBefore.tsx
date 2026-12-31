import React, { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { orgDisplayName } from '@sandforge/shared';
import type {
  BackupDeleteResult,
  BaseMessage,
  CheckpointDeleteResponse,
  CopiesHolding,
  LocalCopiesFound,
  LocalCopy,
  LocalCopyKind,
} from '@sandforge/shared';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { useMessageListener } from '../../hooks/useMessageBus';
import { useOrgStore } from '../../stores/useOrgStore';
import { Button } from '../../components/ui/Button';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { dateTimeFormat, formatStoredDate } from '../../utils/formatters';
import { DeleteQuestion } from './DeleteQuestion';

/** The kinds the list names, in its order: the panel's own first, then the terminal's. */
const KINDS: readonly LocalCopyKind[] = [
  'backup',
  'checkpoint',
  'rewind',
  'snapshot',
  'environment',
];

/** The kinds a terminal deletes: the panel cannot reach their stores' runs. */
const TERMINAL_KINDS: readonly LocalCopyKind[] = ['snapshot', 'environment'];

/** Props for {@link LocalCopiesBefore}. */
export interface LocalCopiesBeforeProps {
  /** The org, by its id in the registry. */
  orgId: string;
  /**
   * What the copies were taken before: a person's records just erased, or a
   * masking verified, whose values were kept at `before`.
   */
  after: 'erasure' | 'masking';
  /** Only the copies taken up to this instant; every copy kept now when absent. */
  before?: string;
  /** What a copy must hold to be named and offered: the records erased, or the objects masked. */
  holding: CopiesHolding;
  /** Prefix of its test ids: `<testId>-before`, `-delete`, `-deleted`. */
  testId: string;
}

/** How many of `copies` are of each kind. */
function countsOf(copies: readonly LocalCopy[]): Map<LocalCopyKind, number> {
  const counts = new Map<LocalCopyKind, number>();
  for (const copy of copies) counts.set(copy.kind, (counts.get(copy.kind) ?? 0) + 1);
  return counts;
}

/**
 * What this machine still keeps of an org's values from before an erasure or
 * a verified masking, read from every store — the panel's backups, the
 * checkpoints and their rewinds' journals, the snapshots of the command line
 * and of an environment's mask resource —, and the offer to delete the ones
 * the panel deletes. Restoring or rewinding to any of them brought back what
 * the erasure or the masking wrote over: the page named the panel's backups
 * alone, after an erasure only.
 *
 * Only a copy that holds the records erased, or an object masked, is named so
 * and offered: every copy of the org was, and one click took checkpoints and
 * backups that held none of them. One that could not be read through, or that
 * says the same person on another record, is said apart and never deleted
 * from here.
 *
 * Says nothing when the machine keeps none.
 */
export const LocalCopiesBefore: React.FC<LocalCopiesBeforeProps> = ({
  orgId,
  after,
  before,
  holding,
  testId,
}) => {
  const { t } = useTranslation();
  const boxId = useId();
  const questionId = useId();
  const [confirming, setConfirming] = useState(false);
  const deleteButton = useRef<HTMLButtonElement>(null);
  // Named in the question: "the org" said nothing of which one's copies go.
  const org = useOrgStore((s) => s.orgs.find((candidate) => candidate.id === orgId));

  const found = useBridgeQuery<LocalCopiesFound>(
    'dataops:copies',
    { orgId, ...(before !== undefined ? { before } : {}), holding },
    { responseType: 'dataops:copies:response', errorType: 'dataops:error' },
  );
  const backups = useBridgeMutation<BackupDeleteResult['payload']>('backup:delete', {
    responseType: 'backup:delete:result',
    errorType: 'dataops:error',
  });
  const checkpoints = useBridgeMutation<CheckpointDeleteResponse['payload']>('checkpoint:delete', {
    responseType: 'checkpoint:delete:response',
    errorType: 'checkpoint:error',
  });

  // Once the deletions asked for have answered, the inventory is read again:
  // what is left is said, the terminal's snapshots among it.
  const refetch = useRef(found.refetch);
  refetch.current = found.refetch;
  const settled =
    (backups.data !== null ||
      backups.error !== null ||
      checkpoints.data !== null ||
      checkpoints.error !== null) &&
    !backups.loading &&
    !checkpoints.loading;
  useEffect(() => {
    if (settled) refetch.current();
  }, [settled]);
  // Deleted from Backups or from Checkpoints, a copy stayed named here, Delete beside it.
  const deletedElsewhere = (message: BaseMessage, own: string | null): void => {
    if (message.correlationId !== own) refetch.current();
  };
  useMessageListener<BaseMessage>('backup:delete:result', (message) =>
    deletedElsewhere(message, backups.requestId),
  );
  useMessageListener<BaseMessage>('checkpoint:delete:response', (message) =>
    deletedElsewhere(message, checkpoints.requestId),
  );

  // One with none of its records left holds nothing to delete or to bring back
  // here. Of the Backups tab, they can be on another host: said apart, as
  // deleting it from here would leave them there, in no list.
  const listed = found.data?.copies ?? [];
  const here = listed.filter((c) => c.nothingLeft !== true);
  const copies = here.filter((c) => c.doubt === undefined);
  const notReadThrough = here.filter((c) => c.doubt === 'unread').length;
  const alike = here.filter((c) => c.doubt === 'alike').length;
  const without = found.data?.without ?? 0;
  const elsewhere = listed.filter((c) => c.kind === 'backup' && c.nothingLeft === true).length;
  const unread = found.data?.unread ?? [];
  const counts = countsOf(copies);
  const deletable = copies.filter((c) => c.kind === 'backup' || c.kind === 'checkpoint');
  const atTerminal = copies.filter((c) => TERMINAL_KINDS.includes(c.kind)).length;
  const deletedBackups = backups.data?.deleted.length ?? 0;
  const deletedCheckpoints = checkpoints.data?.deleted.length ?? 0;
  const busyCheckpoints = checkpoints.data?.busy?.length ?? 0;
  const deletedAny = deletedBackups > 0 || deletedCheckpoints > 0 || busyCheckpoints > 0;

  const deleted = deletedAny && (
    <div className="flex flex-col gap-1" role="status" data-testid={`${testId}-deleted`}>
      {deletedBackups > 0 && (
        <p className="text-xs text-text-secondary">
          {t('dataops.backupsDeleted', { count: deletedBackups })}
        </p>
      )}
      {deletedCheckpoints > 0 && (
        <p className="text-xs text-text-secondary">
          {t('dataops.copies.checkpointsDeleted', { count: deletedCheckpoints })}
        </p>
      )}
      {busyCheckpoints > 0 && (
        <p className="text-xs text-status-warning" data-testid={`${testId}-busy`}>
          {t('dataops.copies.checkpointsBusy', { count: busyCheckpoints })}
        </p>
      )}
    </div>
  );
  const others = without > 0 && (
    <p className="text-xs text-text-secondary" data-testid={`${testId}-without`}>
      {after === 'erasure'
        ? t('dataops.copies.withoutErased', { count: without })
        : t('dataops.copies.withoutMasked', { count: without })}
    </p>
  );
  if (found.data === null) {
    // Reading the copies takes a moment: said, so its silence is no answer.
    if (found.loading) {
      return (
        <p className="text-xs text-text-secondary" role="status" data-testid={`${testId}-reading`}>
          {t('dataops.copies.reading')}
        </p>
      );
    }
    return found.error ? (
      <ErrorBanner
        message={found.error}
        code={found.errorCode}
        data-testid={`${testId}-read-error`}
      />
    ) : null;
  }
  if (here.length === 0 && unread.length === 0 && elsewhere === 0) {
    return deleted || others ? (
      <>
        {deleted}
        {others}
      </>
    ) : null;
  }

  const date =
    formatStoredDate(before, (d) =>
      dateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' }).format(d),
    ) ?? t('common.dateUnknown');
  const failure = backups.error ?? checkpoints.error;

  return (
    <>
      {deleted}
      <div
        className="flex flex-col gap-2 rounded-sm border border-status-warning/40 bg-status-warning/10 px-3 py-2 text-xs text-text-primary"
        data-testid={`${testId}-before`}
      >
        {copies.length > 0 && (
          <p id={boxId}>
            {after === 'erasure'
              ? t('dataops.dsr.backupsBefore', { count: copies.length })
              : t('dataops.copies.beforeMasking', { count: copies.length, date })}
          </p>
        )}
        {copies.length > 0 && (
          <ul className="list-disc pl-5" data-testid={`${testId}-kinds`}>
            {KINDS.filter((kind) => (counts.get(kind) ?? 0) > 0).map((kind) => (
              <li key={kind} data-testid={`${testId}-kind-${kind}`}>
                {t(`dataops.copies.kind.${kind}`, { count: counts.get(kind) ?? 0 })}
              </li>
            ))}
          </ul>
        )}
        {atTerminal > 0 && (
          // In the box's own colour: the secondary one fell short of 4.5:1 on
          // its warning background in the light themes.
          <p data-testid={`${testId}-terminal`}>
            {t('dataops.copies.terminal', { count: atTerminal })}
          </p>
        )}
        {elsewhere > 0 && (
          <p data-testid={`${testId}-elsewhere`}>
            {t('dataops.copies.elsewhere', { count: elsewhere })}
          </p>
        )}
        {notReadThrough > 0 && (
          <p data-testid={`${testId}-not-read-through`}>
            {t('dataops.copies.notReadThrough', { count: notReadThrough })}
          </p>
        )}
        {alike > 0 && (
          <p data-testid={`${testId}-alike`}>{t('dataops.copies.alike', { count: alike })}</p>
        )}
        {unread.length > 0 && (
          <p className="text-status-warning" data-testid={`${testId}-unread`}>
            {t('dataops.copies.unread', {
              count: unread.length,
              folders: unread.map((u) => u.folder).join(', '),
            })}
          </p>
        )}
        {failure && (
          <ErrorBanner
            message={failure}
            code={backups.error ? backups.errorCode : checkpoints.errorCode}
            data-testid={`${testId}-delete-error`}
          />
        )}
        {deletable.length > 0 && (
          <>
            {after === 'masking' && <p>{t('dataops.copies.attestationFirst')}</p>}
            <div>
              <Button
                ref={deleteButton}
                variant="secondary"
                size="sm"
                onClick={() => setConfirming(true)}
                loading={backups.loading || checkpoints.loading}
                // It keeps the keyboard while the deletion it asked for runs.
                focusableWhenDisabled
                aria-describedby={boxId}
                data-testid={`${testId}-delete`}
              >
                {after === 'erasure'
                  ? t('dataops.dsr.deleteBackupsBefore', { count: deletable.length })
                  : t('dataops.copies.delete', { count: deletable.length })}
              </Button>
            </div>
          </>
        )}
        {confirming && (
          <DeleteQuestion
            id={questionId}
            testId={`${testId}-delete`}
            question={t('dataops.copies.deleteConfirm', {
              count: deletable.length,
              org: orgDisplayName(org, orgId),
            })}
            confirmLabel={
              after === 'erasure'
                ? t('dataops.dsr.deleteBackupsBefore', { count: deletable.length })
                : t('dataops.copies.delete', { count: deletable.length })
            }
            // Of a masking that stopped, the backup it reads to go on is among them.
            awaitedBy={deletable.flatMap(({ awaitedBy }) => awaitedBy ?? [])}
            onConfirm={(accord) => {
              setConfirming(false);
              deleteButton.current?.focus();
              const operationIds = deletable.filter((c) => c.kind === 'backup').map((c) => c.id);
              const checkpointIds = deletable
                .filter((c) => c.kind === 'checkpoint')
                .map((c) => c.id);
              backups.reset();
              checkpoints.reset();
              if (operationIds.length > 0) backups.mutate({ orgId, operationIds, ...accord });
              if (checkpointIds.length > 0) checkpoints.mutate({ checkpointIds });
            }}
            onCancel={() => {
              setConfirming(false);
              deleteButton.current?.focus();
            }}
          />
        )}
      </div>
      {others}
    </>
  );
};
