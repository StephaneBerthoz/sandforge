import React, { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle } from 'lucide-react';
import type {
  CheckpointBeforeRunModule,
  CheckpointInvalidReason,
  CheckpointListEntry,
  OrgCheckpoint,
} from '@sandforge/shared';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { DangerConfirm } from '../../components/ui/DangerConfirm';
import { Dialog } from '../../components/ui/Dialog';
import { Icon } from '../../components/ui/Icon';
import { Input } from '../../components/ui/Input';
import {
  formatDate,
  formatFileSize,
  formatNumber,
  formatRelativeTime,
  formatStoredDate,
} from '../../utils/formatters';
import {
  CHECKPOINT_NAME_MAX,
  isCheckpointName,
  objectsWithRecords,
  recordsHeld,
  takenPerObject,
} from './checkpointFacts';
import { listWords } from '../../utils/listWords';

/**
 * Why a checkpoint listed rewinds nothing, as each row says it. A
 * refreshed sandbox names its date when the store knows it.
 */
const WHY_KEYS: Readonly<Record<CheckpointInvalidReason, string>> = {
  damaged: 'checkpoint.list.why.damaged',
  taking: 'checkpoint.list.why.taking',
  failed: 'checkpoint.list.why.failed',
  refreshed: 'checkpoint.list.why.refreshedUndated',
  scratchExpired: 'checkpoint.list.why.scratchExpired',
};

/**
 * The chip of a checkpoint a run took of what it writes before its first
 * write, by the module that ran it: its name can be changed, and says it no
 * more then.
 */
const BEFORE_RUN_KEYS: Readonly<Record<CheckpointBeforeRunModule, string>> = {
  forge: 'checkpoint.list.beforeRun.forge',
  sync: 'checkpoint.list.beforeRun.sync',
  seed: 'checkpoint.list.beforeRun.seed',
  autopilot: 'checkpoint.list.beforeRun.autopilot',
  frozen: 'checkpoint.list.beforeRun.frozen',
  empty: 'checkpoint.list.beforeRun.empty',
  replay: 'checkpoint.list.beforeRun.replay',
};

/** The objects a line names; past them, it counts them. */
const OBJECTS_NAMED = 3;

/** Props for {@link CheckpointList}. */
export interface CheckpointListProps {
  /** The org's checkpoints, newest first, as the store lists them. */
  entries: readonly CheckpointListEntry[];
  /** The org they are of, as the page names it. */
  orgName: string;
  /** Call a checkpoint something else. */
  onRename: (checkpointId: string, name: string) => void;
  /** Keep a checkpoint until it is deleted, or give it back an expiry date. */
  onKeep: (checkpointId: string, keep: boolean) => void;
  /** Delete a checkpoint from this machine, once confirmed. */
  onDelete: (checkpointId: string) => void;
  /** Open what a rewind to a checkpoint would do. */
  onRewind: (checkpointId: string) => void;
  /** Undo the org's last rewind, made to this checkpoint, once confirmed. */
  onUndo: (entry: CheckpointListEntry & { checkpoint: OrgCheckpoint }) => void;
  /** Choose the fields a checkpoint stops comparing. */
  onStopComparing: (checkpoint: OrgCheckpoint) => void;
  /** Export a checkpoint to an encrypted file, at the place the window's save dialog asks for. */
  onExport: (checkpointId: string) => void;
  /** Open the replay of a checkpoint in another org. */
  onReplay: (checkpointId: string) => void;
  /**
   * The checkpoint whose export is under way: its Export… says so, and the
   * others wait for it, the save dialog being one at a time.
   */
  exporting?: string | null;
  /**
   * The checkpoint whose Rewind… takes the keyboard as the list is drawn:
   * the one whose preview, or whose rewind, was just left.
   */
  focusRewind?: string;
}

/** The name a checkpoint is listed by: its own, or its folder's when its file cannot be read. */
function nameOf(entry: CheckpointListEntry): string {
  return entry.checkpoint?.name ?? entry.checkpointId;
}

/**
 * Whether a checkpoint replays in another org: one that rewinds its org, and
 * one of a sandbox refreshed since or of a scratch org expired, which rewinds
 * nothing any more and is still the data it was. Not one being taken, one
 * whose take failed, nor one whose file cannot be read.
 */
function replayable(entry: CheckpointListEntry): boolean {
  return (
    entry.checkpoint !== undefined &&
    (entry.valid || entry.why === 'refreshed' || entry.why === 'scratchExpired')
  );
}

/** Its replays that left records in another org, each as the list names it: the org and its records there. */
function replaysInPlace(entry: CheckpointListEntry): string {
  return (entry.replays ?? [])
    .filter((replay) => replay.inPlace > 0)
    .map(
      (replay) =>
        `${replay.target.name ?? replay.target.organizationId} (${formatNumber(replay.inPlace)})`,
    )
    .join(', ');
}

/**
 * The checkpoints of an org kept on this machine, read without contacting
 * the org: each with when it was taken, the records it holds, the room it
 * takes and how long it is kept, beside its name the run that took it before
 * its first write — "Before Forge run" —, Rewind…, which opens what a rewind to it
 * would do, and Export…, which saves it encrypted for a teammate who rewinds
 * the same org. Beneath, what the store says of it: that it was taken with View
 * All and Modify All per object, its user having no View All Data and Modify
 * All Data; that it expires within days, which its Keep keeps it past; that records deleted
 * before a date can no longer come back once it is older than the recycle
 * bin keeps them; and, on the checkpoint of the org's last rewind, when that
 * rewind was made and until when Undo can take it back. One that cannot be
 * rewound to says why: of a sandbox refreshed since or of a scratch org
 * expired, it replays in another org, kept and exported as any other; else it
 * can only be deleted. Each lists its replays still in place, which deleting
 * it leaves.
 */
export const CheckpointList: React.FC<CheckpointListProps> = ({
  entries,
  orgName,
  onRename,
  onKeep,
  onDelete,
  onRewind,
  onUndo,
  onStopComparing,
  onExport,
  onReplay,
  exporting = null,
  focusRewind,
}) => {
  const { t } = useTranslation();
  const [renaming, setRenaming] = useState<CheckpointListEntry | null>(null);
  const [deleting, setDeleting] = useState<CheckpointListEntry | null>(null);

  const deleteDescription = (entry: CheckpointListEntry): string => {
    const rewoundAt = entry.undo ? entry.checkpoint?.lastRewind?.endedAt : undefined;
    const rewoundOn = rewoundAt ? formatStoredDate(rewoundAt, (d) => formatDate(d)) : null;
    const said = rewoundOn
      ? t('checkpoint.delete.descriptionUndo', {
          name: nameOf(entry),
          org: orgName,
          date: rewoundOn,
        })
      : t('checkpoint.delete.description', { name: nameOf(entry), org: orgName });
    // Deleting it takes nothing of its replays: each is still removed without it.
    const replays = replaysInPlace(entry);
    return replays !== ''
      ? `${said} ${t('checkpoint.replay.list.deleteKeeps', { replays })}`
      : said;
  };

  return (
    <>
      <ul className="flex flex-col gap-2" data-testid="checkpoint-list">
        {entries.map((entry) => (
          <CheckpointRow
            key={entry.checkpointId}
            entry={entry}
            orgName={orgName}
            onRename={() => setRenaming(entry)}
            onKeep={(keep) => onKeep(entry.checkpointId, keep)}
            onDelete={() => setDeleting(entry)}
            onRewind={() => onRewind(entry.checkpointId)}
            onUndo={onUndo}
            onStopComparing={onStopComparing}
            onExport={() => onExport(entry.checkpointId)}
            onReplay={() => onReplay(entry.checkpointId)}
            exporting={exporting === null ? null : exporting === entry.checkpointId}
            focusRewind={focusRewind === entry.checkpointId}
          />
        ))}
      </ul>

      {renaming && (
        <RenameDialog
          entry={renaming}
          onClose={() => setRenaming(null)}
          onSave={(name) => {
            onRename(renaming.checkpointId, name);
            setRenaming(null);
          }}
        />
      )}

      <DangerConfirm
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          if (deleting) onDelete(deleting.checkpointId);
          setDeleting(null);
        }}
        title={deleting ? t('checkpoint.delete.title', { name: nameOf(deleting) }) : ''}
        description={deleting ? deleteDescription(deleting) : ''}
        confirmLabel={t('common.delete')}
      />
    </>
  );
};

/** Props for one row of the list. */
interface CheckpointRowProps {
  entry: CheckpointListEntry;
  orgName: string;
  onRename: () => void;
  onKeep: (keep: boolean) => void;
  onDelete: () => void;
  onRewind: () => void;
  onUndo: CheckpointListProps['onUndo'];
  onStopComparing: CheckpointListProps['onStopComparing'];
  onExport: () => void;
  onReplay: () => void;
  /** Its export is under way (true), another's is (false), or none is (null). */
  exporting: boolean | null;
  /** Its Rewind… takes the keyboard as it is drawn. */
  focusRewind: boolean;
}

/** One checkpoint of the list, with what can be done to it. */
const CheckpointRow: React.FC<CheckpointRowProps> = ({
  entry,
  orgName,
  onRename,
  onKeep,
  onDelete,
  onRewind,
  onUndo,
  onStopComparing,
  onExport,
  onReplay,
  exporting,
  focusRewind,
}) => {
  const { t } = useTranslation();
  const nameId = useId();
  const moreId = useId();
  const rewindRef = useRef<HTMLButtonElement>(null);
  // Back from a preview, the keyboard is where it was before it opened.
  useEffect(() => {
    if (focusRewind) rewindRef.current?.focus();
  }, [focusRewind]);
  // Rename, Export… and Stop comparing fields…, under More: each row put up
  // to six controls on one wrapping line, the expert fix among them. Open
  // while its export runs, so the keyboard comes back to Export… once its
  // dialog closes.
  const [moreOpen, setMoreOpen] = useState(false);
  const moreShown = moreOpen || exporting === true;
  const { checkpoint } = entry;
  const usable = entry.valid && checkpoint !== undefined;
  // Of the org before a refresh, or of a scratch org expired: it rewinds
  // nothing, and replays elsewhere, kept, renamed or exported as any other.
  const elsewhere = replayable(entry) && !usable;
  const kept = replayable(entry) && checkpoint !== undefined ? checkpoint : undefined;
  const inPlace = replaysInPlace(entry);
  const records = checkpoint ? recordsHeld(checkpoint) : 0;
  const objects = checkpoint ? objectsWithRecords(checkpoint) : [];
  const recordsText = t('checkpoint.list.records', {
    count: records,
    formatted: formatNumber(records),
  });
  const takenAt = checkpoint
    ? formatStoredDate(checkpoint.takenAt, (d) => formatRelativeTime(d))
    : null;
  const keptUntil =
    checkpoint && checkpoint.expiresAt !== null
      ? formatStoredDate(checkpoint.expiresAt, (d) => formatDate(d))
      : null;
  const refreshedOn =
    entry.why === 'refreshed' && entry.refreshedAt
      ? formatStoredDate(entry.refreshedAt, (d) => formatDate(d))
      : null;
  const why = !entry.valid
    ? refreshedOn
      ? t('checkpoint.list.why.refreshed', { org: orgName, date: refreshedOn })
      : t(WHY_KEYS[entry.why ?? 'damaged'], { org: orgName })
    : null;
  const deleteButton = (
    <Button
      variant="ghost"
      size="sm"
      onClick={onDelete}
      aria-describedby={nameId}
      data-testid={`checkpoint-delete-${entry.checkpointId}`}
    >
      {t('common.delete')}
    </Button>
  );

  return (
    <li
      className="flex flex-col gap-2 rounded-sm border border-subtle bg-surface-1 p-3"
      data-testid={`checkpoint-row-${entry.checkpointId}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <h3 id={nameId} className="text-sm font-semibold text-text-primary break-words">
              {nameOf(entry)}
            </h3>
            {checkpoint?.beforeRun && (
              <Badge data-testid={`checkpoint-row-before-run-${entry.checkpointId}`}>
                {t(BEFORE_RUN_KEYS[checkpoint.beforeRun.module])}
              </Badge>
            )}
          </div>
          {checkpoint && (
            <p
              className="text-xs text-text-secondary"
              data-testid={`checkpoint-row-facts-${entry.checkpointId}`}
            >
              {[
                takenAt ? t('checkpoint.list.taken', { age: takenAt }) : null,
                objects.length === 0
                  ? recordsText
                  : t('checkpoint.list.recordsOf', {
                      records: recordsText,
                      objects:
                        objects.length <= OBJECTS_NAMED
                          ? listWords(
                              objects.map(({ objectApiName }) => objectApiName),
                              t,
                            )
                          : t('checkpoint.take.objects', {
                              count: objects.length,
                              formatted: formatNumber(objects.length),
                            }),
                    }),
                formatFileSize(checkpoint.bytes),
                checkpoint.expiresAt === null
                  ? t('checkpoint.list.keptForever')
                  : t('checkpoint.list.keptUntil', {
                      date: keptUntil ?? t('common.dateUnknown'),
                    }),
              ]
                .filter((part): part is string => part !== null)
                .join(' · ')}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {usable && (
            <Button
              ref={rewindRef}
              variant="secondary"
              size="sm"
              onClick={onRewind}
              aria-describedby={nameId}
              data-testid={`checkpoint-rewind-${entry.checkpointId}`}
            >
              {t('checkpoint.list.rewind')}
            </Button>
          )}
          {elsewhere && (
            <Button
              variant="secondary"
              size="sm"
              onClick={onReplay}
              aria-describedby={nameId}
              data-testid={`checkpoint-replay-${entry.checkpointId}`}
            >
              {/* Of the sandbox before its refresh, it goes back into that
                  sandbox, refreshed, as a rule: "another org" sent the eye
                  elsewhere. */}
              {entry.why === 'refreshed'
                ? t('checkpoint.replay.openRefreshed', { org: orgName })
                : t('checkpoint.replay.open')}
            </Button>
          )}
          {kept && (
            <label className="flex items-center gap-1.5 text-xs text-text-primary">
              <input
                type="checkbox"
                checked={kept.expiresAt === null}
                onChange={(event) => onKeep(event.target.checked)}
                aria-describedby={nameId}
                data-testid={`checkpoint-keep-${entry.checkpointId}`}
              />
              <span>{t('checkpoint.keep')}</span>
            </label>
          )}
          {kept && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setMoreOpen((open) => !open)}
              disabled={exporting === true}
              focusableWhenDisabled
              aria-expanded={moreShown}
              aria-controls={moreId}
              aria-describedby={nameId}
              data-testid={`checkpoint-more-${entry.checkpointId}`}
            >
              {t('checkpoint.list.more')}
              <Icon name={moreShown ? 'chevron-up' : 'chevron-down'} className="ml-1" />
            </Button>
          )}
          {/* What can only be deleted offers Delete alone, in sight. */}
          {!kept && deleteButton}
        </div>
      </div>
      {kept && (
        <div
          id={moreId}
          hidden={!moreShown}
          className="flex flex-wrap items-center justify-end gap-2"
          data-testid={`checkpoint-more-actions-${entry.checkpointId}`}
        >
          <Button
            variant="ghost"
            size="sm"
            onClick={onRename}
            aria-describedby={nameId}
            data-testid={`checkpoint-rename-${entry.checkpointId}`}
          >
            {t('checkpoint.list.rename')}
          </Button>
          {/* A checkpoint that rewinds its org replays in another one too. */}
          {usable && (
            <Button
              variant="ghost"
              size="sm"
              onClick={onReplay}
              aria-describedby={nameId}
              data-testid={`checkpoint-replay-${entry.checkpointId}`}
            >
              {t('checkpoint.replay.open')}
            </Button>
          )}
          {/* Offered with Keep: a checkpoint being taken, one whose take
              failed and one whose file cannot be read are refused by the
              extension before its save dialog asks anything; one of the org
              before a refresh or of an expired scratch org goes to a teammate
              who replays it. Kept focusable while its export runs, so the
              dialog of its key gives the keyboard back to it. */}
          <Button
            variant="ghost"
            size="sm"
            onClick={onExport}
            loading={exporting === true}
            disabled={exporting !== null}
            focusableWhenDisabled
            aria-describedby={nameId}
            data-testid={`checkpoint-export-${entry.checkpointId}`}
          >
            {t('checkpoint.transfer.export')}
          </Button>
          {/* Also offered by a rewind's result, where automation kept it
              partial: the expert fix this is. */}
          {usable && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onStopComparing(checkpoint)}
              aria-describedby={nameId}
              data-testid={`checkpoint-stop-comparing-${entry.checkpointId}`}
            >
              {t('checkpoint.list.stopComparing')}
            </Button>
          )}
          {/* Last, under More: it stood beside Rewind…, and Rename waited here. */}
          {deleteButton}
        </div>
      )}
      {why && (
        <p
          className="text-xs text-text-primary"
          data-testid={`checkpoint-why-${entry.checkpointId}`}
        >
          {why}
        </p>
      )}
      {elsewhere && (
        <p
          className="text-xs text-text-secondary"
          data-testid={`checkpoint-elsewhere-${entry.checkpointId}`}
        >
          {t('checkpoint.replay.list.elsewhere')}
        </p>
      )}
      {inPlace !== '' && (
        <p
          className="text-xs text-text-primary"
          data-testid={`checkpoint-replays-${entry.checkpointId}`}
        >
          {t('checkpoint.replay.list.inPlace', { replays: inPlace })}
        </p>
      )}
      {usable && <RowLines entry={{ ...entry, checkpoint }} nameId={nameId} onUndo={onUndo} />}
    </li>
  );
};

/** Props for what the store says beneath a usable checkpoint. */
interface RowLinesProps {
  entry: CheckpointListEntry & { checkpoint: OrgCheckpoint };
  /** The id of the row's name, which its buttons are described by. */
  nameId: string;
  onUndo: CheckpointListProps['onUndo'];
}

/**
 * The lines beneath a checkpoint that can be rewound to, only those that
 * apply, each with what it offers: it was taken object by object, holding
 * only what its user saw whole; it expires within days, which the row's
 * Keep keeps it past; its scratch org expires within days, which no Keep outlives, and a
 * Frozen Dataset keeps its data for another org; records deleted before a date can no longer come back with their Id,
 * once it is older than the recycle bin's fifteen days; the org's last
 * rewind was made to it, and Undo takes it back until a date, sooner if the
 * bin fills. Every date is the store's, so the list, Home and the command
 * line say the same.
 */
const RowLines: React.FC<RowLinesProps> = ({ entry, nameId, onUndo }) => {
  const { t } = useTranslation();
  const { checkpoint, checkpointId } = entry;
  const expiresIn =
    entry.expiresSoon && checkpoint.expiresAt !== null
      ? formatStoredDate(checkpoint.expiresAt, (d) => formatRelativeTime(d))
      : null;
  const reachSince = entry.binReachSince
    ? formatStoredDate(entry.binReachSince, (d) => formatDate(d))
    : null;
  const undoUntil = entry.undo ? formatStoredDate(entry.undo.until, (d) => formatDate(d)) : null;
  const rewoundAt = checkpoint.lastRewind?.endedAt;
  const rewoundOn = rewoundAt ? formatStoredDate(rewoundAt, (d) => formatDate(d)) : null;
  const perObject = takenPerObject(checkpoint);
  // The day a scratch org goes is a day it lives through whole: read as this
  // machine's midnight, so no time zone moves it to the day before.
  const scratchDay = checkpoint.org.scratchExpiresAt;
  const scratchGoes =
    entry.scratchExpiresSoon && scratchDay !== undefined
      ? formatStoredDate(
          /^\d{4}-\d{2}-\d{2}$/.test(scratchDay) ? `${scratchDay}T00:00:00` : scratchDay,
          (d) => formatDate(d),
        )
      : null;
  if (
    !perObject &&
    expiresIn === null &&
    scratchGoes === null &&
    reachSince === null &&
    undoUntil === null
  ) {
    return null;
  }
  return (
    <div className="flex flex-col gap-1 text-xs text-text-primary">
      {perObject && (
        <p data-testid={`checkpoint-per-object-${checkpointId}`}>
          {t('checkpoint.list.access.perObject')}
        </p>
      )}
      {/* Kept by the row's one Keep: a button of its own here made two
          controls of one act on the same row. */}
      {expiresIn !== null && (
        <p
          className="flex flex-wrap items-center gap-2"
          data-testid={`checkpoint-expires-${checkpointId}`}
        >
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-status-warning" aria-hidden="true" />
          <span>{t('checkpoint.list.expiresSoon', { when: expiresIn })}</span>
        </p>
      )}
      {scratchGoes !== null && (
        <p
          className="flex items-start gap-2"
          data-testid={`checkpoint-scratch-expires-${checkpointId}`}
        >
          <AlertTriangle
            className="mt-0.5 h-3.5 w-3.5 shrink-0 text-status-warning"
            aria-hidden="true"
          />
          <span>{t('checkpoint.list.scratchExpiresSoon', { date: scratchGoes })}</span>
        </p>
      )}
      {reachSince !== null && (
        <p className="flex items-start gap-2" data-testid={`checkpoint-bin-reach-${checkpointId}`}>
          <AlertTriangle
            className="mt-0.5 h-3.5 w-3.5 shrink-0 text-status-warning"
            aria-hidden="true"
          />
          <span>{t('checkpoint.list.binReach', { date: reachSince })}</span>
        </p>
      )}
      {undoUntil !== null && (
        <p
          className="flex flex-wrap items-center gap-2"
          data-testid={`checkpoint-rewound-${checkpointId}`}
        >
          <span>
            {rewoundOn !== null
              ? t('checkpoint.list.rewound', { date: rewoundOn, until: undoUntil })
              : t('checkpoint.list.rewoundUndated', { until: undoUntil })}
          </span>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onUndo(entry)}
            aria-describedby={nameId}
            data-testid={`checkpoint-undo-${checkpointId}`}
          >
            {t('checkpoint.undo.open')}
          </Button>
        </p>
      )}
    </div>
  );
};

/** Props for the rename dialog. */
interface RenameDialogProps {
  entry: CheckpointListEntry;
  onClose: () => void;
  onSave: (name: string) => void;
}

/** What a checkpoint is called, changed: one line of text, as at its take. */
const RenameDialog: React.FC<RenameDialogProps> = ({ entry, onClose, onSave }) => {
  const { t } = useTranslation();
  const inputId = useId();
  const [name, setName] = useState(nameOf(entry));
  const valid = isCheckpointName(name);
  const save = (): void => {
    if (valid) onSave(name.trim());
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('checkpoint.rename.title', { name: nameOf(entry) })}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} data-testid="checkpoint-rename-cancel">
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            onClick={save}
            disabled={!valid}
            data-testid="checkpoint-rename-save"
          >
            {t('common.save')}
          </Button>
        </>
      }
    >
      <Input
        id={inputId}
        label={t('checkpoint.name')}
        value={name}
        maxLength={CHECKPOINT_NAME_MAX}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') save();
        }}
        error={valid ? undefined : t('checkpoint.nameRule')}
        data-testid="checkpoint-rename-input"
      />
    </Dialog>
  );
};
