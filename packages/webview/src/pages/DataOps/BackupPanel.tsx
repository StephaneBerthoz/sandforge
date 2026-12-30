import React, { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { BACKUP_MAX_RECORDS_PER_OBJECT } from '@sandforge/shared';
import type {
  BackupObjectHeld,
  BackupSetSummary,
  BackupSummary,
  BackupStatus,
  RefusedRows,
  RestoreShortObject,
  RewindErasedSince,
  ValueRefused,
} from '@sandforge/shared';
import { Card, CardHeader, CardBody } from '../../components/ui/Card';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { DangerConfirm } from '../../components/ui/DangerConfirm';
import { EmptyState } from '../../components/ui/EmptyState';
import { Icon } from '../../components/ui/Icon';
import { ProgressBar } from '../../components/ui/ProgressBar';
import { ReadAsNotice } from '../../components/ui/ReadAsNotice';
import { useOutcomeFocus, useWorkFocus } from '../../hooks/useOutcomeFocus';
import { formatNumber, formatStoredDate, uiLocale } from '../../utils/formatters';
import { restoreShortfallWords } from '../../utils/restoreEnded';
import { BackupNotes } from './BackupNotes';
import { NotHere } from './NotHere';
import { BackupVerify, RestoreRefusedReasons } from './dataOpsParts';
import { RunStopControl } from './RunStopControl';
import { SliceSetRow } from './SliceSetRow';
import { AwaitedNote } from './BackupAwaited';
import { DeleteQuestion, type DeletionAccord } from './DeleteQuestion';
import { DataOpsAutomation, NO_ACCORD, type DataOpsAutomationAccord } from './DataOpsAutomation';
import { RestoreErasedSince } from './RestoreErasedSince';
import { RestoreValuesRefused } from './RestoreValuesRefused';
import { latestErased, type RestoreRefused } from './restoreRefused';
import { withColon } from '../../i18n/typography';

/** What the last restore did, as its answer counts it. */
export interface RestoreCounts {
  /** Whether its user stopped it before its end: the same restore puts the rest back. */
  cancelled?: boolean;
  /** Rows written back. */
  written: number;
  /** Records deleted since the backup and brought back from the recycle bin, written over or not. */
  broughtBack?: number;
  /** Others may have come back with those: it was stopped, or a read refused, before it could look. */
  broughtBackAtLeast?: boolean;
  /** Rows the org already held as the backup does, which it left alone. */
  unchanged: number;
  /** Rows the org refused. */
  failed: number;
  /** Rows left as someone changed them while their update waited to go again: the org refused nothing. */
  changedMeanwhile?: number;
  /** Why they were not put back, by object. */
  refusals?: readonly RefusedRows[];
  /** The objects its backup had only part of, whose other records stay as they are. */
  shortfall?: readonly RestoreShortObject[];
  /**
   * Of a Sync run's backup, the records changed or deleted since the run,
   * which the restore left as they are, per object; `runNotKept` when the run
   * is no longer kept and every record read as changed since. Of a masking's,
   * those someone changed while it was writing, `whileMasking`, by their ids.
   */
  keptChanged?: {
    objects: ReadonlyArray<{ objectApiName: string; count: number }>;
    runNotKept?: boolean;
    whileMasking?: { recordIds: readonly string[] };
  };
  /**
   * Rows written back that the org holds otherwise once read again — its
   * automation set them again —, per object, with the fields that differ.
   */
  notHeld?: ReadonlyArray<{ objectApiName: string; count: number; fields: readonly string[] }>;
  /** Rows written back whose encrypted fields the user reads masked, so were not read back. */
  notReadBack?: ReadonlyArray<{ objectApiName: string; count: number; fields: readonly string[] }>;
  /** Values of the backup the org refused, per field: their records went back without them. */
  valuesRefused?: readonly ValueRefused[];
  /**
   * Of a set of slices, the slices written back, and those restored before,
   * which the restore did not write again.
   */
  slices?: { restored: readonly number[]; skipped: readonly number[] };
  /**
   * Of a masking's backup, the records changed after it was read and before
   * they were masked: those that hold what they held last, and those that hold
   * their first values, as nothing tells who wrote the others.
   */
  changedSince?: { latest: number; unsure: number };
  /**
   * Of a masking whose backup is all back, whether each record was read again
   * with the values it gives back: false, the masking still counts.
   */
  maskingLifted?: boolean;
  /**
   * The fields it still counts for, and why when that is known: those the
   * restore could not write, those the org refused a value of, whether slices
   * put back before hold other values now, whether what it wrote could not be
   * read again, and the encrypted fields read masked.
   */
  maskingCounts?: {
    fields?: readonly string[];
    leftOut?: readonly string[];
    refused?: readonly string[];
    slicesBefore?: boolean;
    unproven?: boolean;
    readMasked?: readonly string[];
  };
}

/** How a restore writes, as its confirmation's boxes say. */
export interface RestoreOptions {
  /**
   * Write every row of the backup back, rather than read the org first and
   * write only the rows that changed since.
   */
  rewriteAll: boolean;
  /**
   * Of a Sync run's backup, restore the records changed or deleted since the
   * run too, rather than leave them as they are, as removing the run does;
   * of a masking's, those someone changed while it was writing.
   */
  includeChanged: boolean;
  /**
   * Of a backup kept before DataOps erased a person, restore it all the
   * same, the person brought back: when the last erasure of the list the box
   * was ticked under ended. Another list, read since, finds it unticked.
   */
  erasedShownAt?: string;
}

/** How a set's restore writes: the records it leaves are put back too only when asked. */
export type SetRestoreOptions = Pick<RestoreOptions, 'rewriteAll' | 'erasedShownAt'> & {
  includeChanged?: true;
};

/** Rows a REST call writes back: a restore compares, then writes what differs, 200 a call. */
const RESTORE_BATCH = 200;

/**
 * The requests a restore of these slices sends, about: each slice goes back
 * from its own backup, 200 rows a batch, and a batch looks for its rows in
 * the recycle bin, reads what the org holds, writes what differs and reads
 * the write again (a before-save Flow or a trigger answers success and holds
 * another value) — the read of the org's values left out when every row is
 * written back. A wide object reads in more than one request; a batch with
 * nothing to write sends neither the write nor its read: an estimate.
 */
function setRestoreRequests(slices: readonly { rows: number }[], rewriteAll: boolean): number {
  const batches = slices.reduce((sum, s) => sum + Math.ceil(s.rows / RESTORE_BATCH), 0);
  return batches * (rewriteAll ? 3 : 4);
}

const STATUS_VARIANT: Record<BackupStatus, 'default' | 'success' | 'warning' | 'error' | 'info'> = {
  pending: 'default',
  running: 'info',
  completed: 'success',
  failed: 'error',
  expired: 'warning',
};

/**
 * The word for each status, in the interface language. The badge printed the
 * stored code, "completed" in lower-case English whatever the language.
 */
const STATUS_KEY: Record<BackupStatus, string> = {
  pending: 'dataops.backupStatus.pending',
  running: 'dataops.backupStatus.running',
  completed: 'dataops.backupStatus.completed',
  failed: 'dataops.backupStatus.failed',
  expired: 'dataops.backupStatus.expired',
};

/**
 * Whether a backup holds only part of what it read: one stopped at the cap,
 * or whose read failed after it kept some rows. It wore a green "completed"
 * on the Backup tab above its own note saying a cap stopped it, while the
 * Restore tab called the same backup Partial.
 */
export function isPartialBackup(backup: BackupSummary): boolean {
  return backup.partial === true || (backup.status === 'failed' && backup.totalRecords > 0);
}

/**
 * Whether a backup holds rows to put back: one that completed, or whose read
 * failed part-way after it kept some. One kept with no row has nothing to
 * restore; one that failed part-way was once listed on the Backup tab alone,
 * and only the command line could restore it.
 */
export function isRestorable(backup: BackupSummary): boolean {
  return backup.status === 'completed' || (backup.status === 'failed' && backup.totalRecords > 0);
}

/**
 * How many objects a backup holds, and which. The card said "2 objects" and
 * never named them, so nothing told which backup held the object to restore.
 */
export const BackupObjects: React.FC<{ backup: BackupSummary }> = ({ backup }) => {
  const { t } = useTranslation();
  return (
    <div className="flex gap-4 text-xs text-text-secondary">
      <span data-testid={`backup-objects-${backup.operationId}`}>
        {backup.objectResults.length === 0
          ? t('common.objectCount', { count: 0 })
          : t('dataops.backupObjectNames', {
              count: backup.objectResults.length,
              objects: backup.objectResults.map((o) => o.objectApiName).join(', '),
            })}
      </span>
    </div>
  );
};

/**
 * One object a backup holds only part of: the rows read, the rows the org
 * held, and why it stopped — or that the backup failed before it read the
 * object at all.
 */
function shortObjectLine(o: BackupObjectHeld, t: TFunction): string {
  if (o.stoppedAt === 'not_reached') {
    return t('dataops.backupNotReached', { object: o.objectApiName });
  }
  const values = {
    object: o.objectApiName,
    read: formatNumber(o.recordCount),
    held: o.orgCount === undefined ? '' : formatNumber(o.orgCount),
  };
  if (o.stoppedAt === 'cap') {
    // Past what any backup holds of one object, the setting it named raises
    // nothing: what copies the whole object is said instead.
    if (o.orgCount !== undefined && o.orgCount > BACKUP_MAX_RECORDS_PER_OBJECT) {
      return t('dataops.backupStoppedPastMax', values);
    }
    return o.orgCount === undefined
      ? t('dataops.backupStoppedAtCapUncounted', values)
      : t('dataops.backupStoppedAtCap', values);
  }
  return o.orgCount === undefined
    ? t('dataops.backupReadFailedUncounted', values)
    : t('dataops.backupReadFailed', values);
}

/**
 * What a partial backup holds of each object it holds only part of. A restore
 * brings back those rows only, and the rest of each object stays as it is —
 * masked, after a masking run. A backup taken since the cap says, per object,
 * the rows read against the rows the org held and whether the cap stopped it
 * or the read failed, and names each object a failure kept it from reading;
 * an older one, which stopped at the tier's bound, says what it recorded.
 */
export const BackupPartialNote: React.FC<{ backup: BackupSummary; 'data-testid': string }> = ({
  backup,
  'data-testid': testId,
}) => {
  const { t } = useTranslation();
  const short = backup.objectResults.filter((o) => o.truncated);
  const explained = short.filter((o) => o.stoppedAt !== undefined);
  const older = short.filter((o) => o.stoppedAt === undefined);
  return (
    <div
      className="mt-2 flex flex-col gap-1 text-xs text-status-warning"
      role="note"
      data-testid={testId}
    >
      {older.length > 0 && (
        <p>
          {t('dataops.backupPartial', {
            objects: older
              .map((o) => `${o.objectApiName} (${formatNumber(o.recordCount)})`)
              .join(', '),
          })}
        </p>
      )}
      {explained.length > 0 && (
        <>
          <p>{t('dataops.backupPartialLead')}</p>
          <ul className="list-disc pl-4">
            {explained.map((o) => (
              <li key={o.objectApiName}>{shortObjectLine(o, t)}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
};

/** The moment a backup was taken, as its cards name it. */
function takenAt(backup: BackupSummary, t: TFunction): string {
  return (
    formatStoredDate(backup.timestamp, (date) => date.toLocaleString(uiLocale())) ??
    t('common.dateUnknown')
  );
}

/**
 * What a restore of `backup` writes over: the rows changed since it get its
 * values back whoever changed them, or, of a Sync run's, the records changed
 * since the run are left as they are unless asked. Of a masking's, so are
 * those someone changed while it was writing.
 */
function restoreSentence(backup: BackupSummary, includeChanged: boolean, t: TFunction): string {
  const date = takenAt(backup, t);
  return backup.origin === 'sync' && !includeChanged
    ? t('dataops.restoreConfirm.syncKept', { date })
    : withLeft(t('dataops.restoreConfirm.changed', { date }), backup, includeChanged, t);
}

/** `sentence`, then what a restore of a masking's values leaves as it is, when it leaves some. */
function withLeft(
  sentence: string,
  kept: { changedAsItWrote?: number },
  includeChanged: boolean,
  t: TFunction,
): string {
  return kept.changedAsItWrote && !includeChanged
    ? [sentence, t('dataops.restoreConfirm.maskingKept')].join(' ')
    : sentence;
}

/** The ids a note names; its answer, and the log, name more of them. */
const MOST_IDS_NAMED = 10;

/** The slices a restore of a set reaches: those named, or every slice taken not restored yet. */
function slicesRestored(
  set: BackupSetSummary,
  asked: readonly number[] | undefined,
  rewriteAll: boolean,
): BackupSetSummary['slices'] {
  const taken = set.slices.filter((s) => s.state !== 'pending');
  return asked
    ? taken.filter((s) => asked.includes(s.index))
    : taken.filter((s) => rewriteAll || s.restoredAt === undefined);
}

/** BackupPanel component props. */
export interface BackupPanelProps {
  /**
   * The org a restore writes to, by the name the page shows it under: named
   * in the empty list and in the question a Restore asks.
   */
  orgName?: string;
  /**
   * The org a restore writes to, by its id in the registry: its question
   * reads what the org runs as the backup's values go back, and waits for it.
   * Without it, no such read, and the restore carries no acceptance of what
   * fires.
   */
  orgId?: string;
  /** Open Masking, where Create backup takes one: what an empty list offers. */
  onCreateBackup?: () => void;
  backups?: BackupSummary[];
  /**
   * The sets of slices of the org, one row each: a masking or a backup run
   * in slices, each slice a backup of its own.
   */
  sets?: BackupSetSummary[];
  /**
   * The backup or the set a masking run's result opened the tab on: its entry
   * is brought into view, and a set shows its slices.
   */
  openedId?: string;
  /** Put a backup back into the org, once its question is answered yes. */
  onRestore?: (
    operationId: string,
    options: RestoreOptions,
    accord?: DataOpsAutomationAccord,
  ) => void;
  /** Restore a set: every slice not restored yet, or the slices named. */
  onRestoreSet?: (
    setId: string,
    slices: number[] | undefined,
    options: SetRestoreOptions,
    accord?: DataOpsAutomationAccord,
  ) => void;
  /**
   * The restore just refused for a person erased since its copy was kept: its
   * question is asked again, on the list the refusal gives.
   */
  restoreRefused?: RestoreRefused | null;
  /** Told once that refusal is taken up: it asks once, not each time the tab is found again. */
  onRestoreRefusedAsked?: () => void;
  isRestoring?: boolean;
  restoreProgress?: { completed: number; total: number };
  /** What the last restore wrote, left alone and had refused. */
  lastRestore?: RestoreCounts;
  /** Save this backup, records included, to a file, so it can leave the machine. */
  onExport?: (operationId: string) => void;
  /** Delete one backup or set from this machine, once asked to confirm. */
  onDelete?: (operationId: string, accord: DeletionAccord) => void;
  /** Delete every backup of the org from this machine, once asked to confirm. */
  onDeleteAll?: (accord: DeletionAccord) => void;
  /** A deletion is in flight. */
  isDeleting?: boolean;
  /** Stop the restore in progress: shown while it runs (`RunStopControl`). */
  onStop?: () => void;
  /** Whether that stop was sent and not refused. */
  stopRequested?: boolean;
  /**
   * Open Checkpoints on a take of the org: offered where a checkpoint can be
   * taken, a connected sandbox, scratch org or Developer Edition.
   */
  onTakeCheckpoint?: () => void;
}

/** `ids` as a note names them: the first of them. */
function namedIds(ids: readonly string[]): string {
  return ids.slice(0, MOST_IDS_NAMED).join(', ') + (ids.length > MOST_IDS_NAMED ? ', …' : '');
}

/** What a restore's question asks before anything is sent. */
const ASKED_NONE: RestoreOptions = { rewriteAll: false, includeChanged: false };

/**
 * The Backups tab: every backup of the org on this machine, one list, each
 * with Restore…, Export and Delete. The list was on two tabs: Backup showed
 * Export, Restore showed Delete and, once a card was clicked, Restore. How a
 * restore writes is asked in its question, not ticked above the list.
 */
export const BackupPanel: React.FC<BackupPanelProps> = ({
  orgName,
  orgId,
  onCreateBackup,
  backups = [],
  sets = [],
  openedId,
  onRestore,
  onRestoreSet,
  restoreRefused = null,
  onRestoreRefusedAsked,
  isRestoring = false,
  restoreProgress,
  lastRestore,
  onExport,
  onDelete,
  onDeleteAll,
  isDeleting = false,
  onStop,
  stopRequested = false,
  onTakeCheckpoint,
}) => {
  const { t } = useTranslation();
  const checkpointWhyId = useId();
  /** The set a Restore asks about, and the slices it names: every one not restored yet when none. */
  const [askingSet, setAskingSet] = useState<{ setId: string; slices?: number[] } | null>(null);
  /** The sets whose slices were shown or hidden by hand; one opened on otherwise shows them. */
  const [toggled, setToggled] = useState<Readonly<Record<string, boolean>>>({});
  /**
   * What a Delete asks to confirm: one backup, by its id, or every one of the
   * org. A backup deleted cannot be restored, so the first click only asks.
   */
  const [confirming, setConfirming] = useState<{ one: string } | 'all' | null>(null);
  /**
   * The backup a Restore asks about. A restore writes into the org, over
   * every row changed since the backup whoever changed it: it is sent only
   * once its question, which names the org, is answered yes.
   */
  const [asking, setAsking] = useState<string | null>(null);
  /** How the restore asked writes, as its question's boxes say: neither ticked as it opens. */
  const [options, setOptions] = useState<RestoreOptions>(ASKED_NONE);
  /** What the refusal that asked the question again says was erased, if one did. */
  const [erasedRefused, setErasedRefused] = useState<RewindErasedSince | undefined>(undefined);
  /** What the question's read of the org's automation lets through and mutes. */
  const [accord, setAccord] = useState<DataOpsAutomationAccord>(NO_ACCORD);
  /** Why the question waits on that read, if it does. */
  const [automationHeld, setAutomationHeld] = useState<string | undefined>(undefined);
  const questionId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const restoring = useWorkFocus<HTMLDivElement>(isRestoring ? 'restoring' : null);
  const restoreResult = useOutcomeFocus<HTMLParagraphElement>(
    lastRestore && !isRestoring ? 'restored' : null,
  );
  /** Each backup's entry, where its first button is found to take the focus. */
  const entries = useRef(new Map<string, HTMLDivElement>());
  /** Each backup's Delete, which its question hands the focus back to. */
  const deleteButtons = useRef(new Map<string, HTMLButtonElement>());
  const deleteAllButton = useRef<HTMLButtonElement>(null);
  /**
   * A deletion confirmed: the backups it takes, where the first of them stood
   * among those listed, and the Delete that asked, which holds the focus until
   * they are gone.
   */
  const afterDelete = useRef<{
    gone: readonly string[];
    place: number;
    opener: HTMLElement | null;
  } | null>(null);

  // A backup deleted or gone from the list while its Restore asks takes the
  // question with it.
  const askedBackup =
    asking === null
      ? undefined
      : backups.find((b) => b.operationId === asking && isRestorable(b) && b.nothingHere !== true);
  // So does a set gone, and the slices its question would restore.
  const askedSet =
    askingSet === null
      ? undefined
      : sets.find((s) => s.setId === askingSet.setId && s.nothingHere !== true);
  const askedSlices = askedSet
    ? slicesRestored(askedSet, askingSet?.slices, options.rewriteAll)
    : [];
  /** Per object, the rows the asked restore of a set puts back. */
  const askedObjects = [...new Set(askedSlices.map((s) => s.objectApiName))].map((name) => ({
    objectApiName: name,
    records: askedSlices
      .filter((s) => s.objectApiName === name)
      .reduce((sum, s) => sum + s.rows, 0),
  }));

  // A restore refused for a person erased since asks again at once, as it was
  // asked: its question closed on the yes, and the refusal named a box that
  // was nowhere on screen. A question opened meanwhile keeps its place.
  const questionOpen = asking !== null || askingSet !== null || confirming !== null;
  useEffect(() => {
    if (!restoreRefused) return;
    onRestoreRefusedAsked?.();
    if (questionOpen) return;
    const { asked, erasedSince } = restoreRefused;
    if (asked.ofSet) {
      setAskingSet({ setId: asked.id, ...(asked.slices ? { slices: asked.slices } : {}) });
    } else {
      setAsking(asked.id);
    }
    // The box answers for one list alone: it is left to tick under this one.
    setOptions({ ...asked.options, erasedShownAt: undefined });
    setAccord(asked.accord ?? NO_ACCORD);
    setErasedRefused(erasedSince);
  }, [restoreRefused, onRestoreRefusedAsked, questionOpen]);

  // Opened from a masking run's result, the tab brings the backup it named
  // into view: the list can be long, and nothing was selected any more.
  useEffect(() => {
    if (openedId) entries.current.get(openedId)?.scrollIntoView?.({ block: 'nearest' });
  }, [openedId]);

  // Its question gone with the answer, the focus fell to <body>: Confirm and
  // Cancel hand it back to the Delete that asked, and once the backups a
  // deletion took leave the list, to the first button of the entry now in
  // that place, the one before it when it was the last, or the heading when
  // none is left. A keyboard that went on meanwhile stays where it went.
  useEffect(() => {
    const pending = afterDelete.current;
    if (!pending) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body && active !== pending.opener) {
      afterDelete.current = null;
      return;
    }
    if (backups.some((b) => pending.gone.includes(b.operationId))) return;
    afterDelete.current = null;
    const next = backups[Math.min(pending.place, backups.length - 1)];
    const button = next
      ? entries.current.get(next.operationId)?.querySelector<HTMLElement>('button')
      : undefined;
    (button ?? headingRef.current)?.focus();
  });

  /** Answer a Delete's question: the focus goes back to the Delete that asked it. */
  const answered = (opener: HTMLElement | null | undefined): void => {
    setConfirming(null);
    opener?.focus();
  };

  /** Close a restore's question, its boxes unticked for the next one. */
  const closeQuestion = (): void => {
    setAsking(null);
    setAskingSet(null);
    setOptions(ASKED_NONE);
    setAccord(NO_ACCORD);
    setErasedRefused(undefined);
  };

  /** The box that puts back too what the restore of `id` leaves as it is, asked with it. */
  const includeChangedBox = (id: string, label: string) => (
    <label className="flex items-start gap-2 text-xs text-text-primary">
      <input
        type="checkbox"
        className="mt-0.5"
        checked={options.includeChanged}
        onChange={(e) => setOptions((was) => ({ ...was, includeChanged: e.target.checked }))}
        data-testid={`restore-include-changed-${id}`}
      />
      <span>{label}</span>
    </label>
  );

  /** The box that writes every row back, asked in a restore's question. */
  const rewriteAllBox = (
    <label className="flex items-start gap-2 text-xs text-text-primary">
      <input
        type="checkbox"
        className="mt-0.5"
        checked={options.rewriteAll}
        onChange={(e) => setOptions((was) => ({ ...was, rewriteAll: e.target.checked }))}
        data-testid="restore-rewrite-all"
      />
      <span>{t('dataops.restoreRewriteAll')}</span>
    </label>
  );

  /**
   * What DataOps erased since the backup or the set asked about was kept,
   * asked in its question with a box left unticked, and what the question
   * waits on until it is ticked: a restore of it brought the person back.
   */
  const erasedAsked = (erasedSince: RewindErasedSince | undefined) => ({
    box: erasedSince ? (
      <RestoreErasedSince
        erasedSince={erasedSince}
        accepted={options.erasedShownAt === erasedSince.at}
        outdated={options.erasedShownAt !== undefined && options.erasedShownAt !== erasedSince.at}
        refused={erasedRefused !== undefined}
        onAccept={(accepted) =>
          setOptions((was) => ({ ...was, erasedShownAt: accepted ? erasedSince.at : undefined }))
        }
      />
    ) : null,
    held:
      erasedSince && options.erasedShownAt !== erasedSince.at
        ? t('dataops.restoreConfirm.erasedSince.held')
        : undefined,
  });
  /** The backups and sets listed whose records are on another host: deleted from here, those stay. */
  const elsewhere = [...backups, ...sets].filter((one) => one.nothingHere === true).length;
  const backupErased = erasedAsked(
    askedBackup && latestErased(askedBackup.erasedSince, erasedRefused),
  );
  const setErased = erasedAsked(askedSet && latestErased(askedSet.erasedSince, erasedRefused));
  /** What a question waits on: the read of the org's automation first, then the box of an erasure. */
  const heldBy = (erasedHeld: string | undefined): { held?: string } => {
    const held = (orgId ? automationHeld : undefined) ?? erasedHeld;
    return held !== undefined ? { held } : {};
  };

  /** What the last restore says of the masking it put back: lifted, or why it still counts. */
  const { maskingLifted, maskingCounts, changedSince } = lastRestore ?? {};
  const figure = (count: number) => ({ count, formatted: formatNumber(count) });
  const changedSaid = [
    ...(changedSince?.latest ? [t('dataops.slices.set.latest', figure(changedSince.latest))] : []),
    ...(changedSince?.unsure ? [t('dataops.slices.set.unsure', figure(changedSince.unsure))] : []),
  ];
  /** The fields it still counts for and no reason says why, though every record is back. */
  const stillCounts =
    maskingCounts?.slicesBefore || maskingCounts?.unproven || maskingCounts?.readMasked
      ? []
      : (maskingCounts?.fields ?? []).filter(
          (of) => !maskingCounts?.leftOut?.includes(of) && !maskingCounts?.refused?.includes(of),
        );
  const maskingSaid = maskingLifted
    ? [t('dataops.slices.set.lifted')]
    : [
        ...(stillCounts.length > 0
          ? [t('dataops.slices.set.stillCounts', { fields: stillCounts.join(', ') })]
          : []),
        ...(maskingCounts?.slicesBefore ? [t('dataops.slices.set.notLifted')] : []),
        ...(maskingCounts?.unproven ? [t('dataops.slices.set.unproven')] : []),
        ...(maskingCounts?.readMasked
          ? [t('dataops.slices.set.readMasked', { fields: maskingCounts.readMasked.join(', ') })]
          : []),
        ...(maskingCounts?.leftOut
          ? [t('dataops.slices.set.leftOut', { fields: maskingCounts.leftOut.join(', ') })]
          : []),
        ...(maskingCounts?.refused
          ? [t('dataops.slices.set.refused', { fields: maskingCounts.refused.join(', ') })]
          : []),
      ];

  return (
    <div className="flex flex-col gap-3" data-testid="backup-panel">
      <h2
        ref={headingRef}
        tabIndex={-1}
        className="text-sm font-semibold text-text-primary focus:outline-hidden"
      >
        {t('dataops.backup')}
      </h2>

      {/* A backup holds only the objects the templates mask: it is no way
          back from a Seed, a Sync or a Forge run on the others. A checkpoint
          is that way back, said where the backups are looked for. */}
      {onTakeCheckpoint && (
        <div
          className="flex flex-wrap items-center gap-2 rounded-md border border-subtle bg-surface-1 px-3 py-2 text-xs"
          data-testid="backup-checkpoint"
        >
          <Icon name="history" className="text-sm text-hue-indigo" />
          <p id={checkpointWhyId} className="min-w-0 flex-1 text-text-primary">
            {t('dataops.checkpointBeforeRisk')}
          </p>
          <Button
            variant="secondary"
            size="sm"
            onClick={onTakeCheckpoint}
            aria-describedby={checkpointWhyId}
            data-testid="backup-checkpoint-take"
          >
            {t('dataops.takeCheckpoint')}
          </Button>
        </div>
      )}

      {isRestoring && (
        <div
          ref={restoring}
          role="group"
          aria-label={t('dataops.restoreInProgress')}
          tabIndex={-1}
          className="flex flex-col gap-3 focus:outline-hidden"
          data-testid="restore-running"
        >
          {onStop && (
            <RunStopControl onStop={onStop} requested={stopRequested} testId="restore-stop" />
          )}
          {restoreProgress && (
            <div data-testid="restore-progress">
              <ProgressBar
                value={restoreProgress.completed}
                max={restoreProgress.total}
                label={t('dataops.restoreInProgress')}
                showPercent
              />
            </div>
          )}
        </div>
      )}

      {lastRestore && !isRestoring && (
        <p
          ref={restoreResult}
          tabIndex={-1}
          className="text-xs text-text-secondary focus:outline-hidden"
          role="status"
          data-testid="restore-result"
        >
          {lastRestore.cancelled &&
            orgName &&
            `${t('common.restoreEnded.cancelled', { org: orgName })} `}
          {t('dataops.restoreResult', {
            written: lastRestore.written,
            unchanged: lastRestore.unchanged,
            failed: lastRestore.failed,
          })}
        </p>
      )}
      {lastRestore?.changedMeanwhile && !isRestoring ? (
        <p
          className="text-xs text-text-secondary"
          role="status"
          data-testid="restore-changed-meanwhile"
        >
          {t('dataops.restoreChangedMeanwhile', {
            count: lastRestore.changedMeanwhile,
            formatted: formatNumber(lastRestore.changedMeanwhile),
          })}
        </p>
      ) : null}
      {lastRestore?.refusals && !isRestoring && (
        <RestoreRefusedReasons refusals={lastRestore.refusals} testIdPrefix="restore" />
      )}
      {lastRestore?.shortfall && !isRestoring && (
        <p className="text-xs text-text-secondary" role="status" data-testid="restore-shortfall">
          {restoreShortfallWords(lastRestore.shortfall, t)}
        </p>
      )}
      {lastRestore?.broughtBack ? (
        <p className="text-xs text-text-secondary" role="status" data-testid="restore-brought-back">
          {t(
            lastRestore.broughtBackAtLeast
              ? 'dataops.restoreBroughtBackAtLeast'
              : 'dataops.restoreBroughtBack',
            { records: formatNumber(lastRestore.broughtBack) },
          )}
        </p>
      ) : null}
      {lastRestore?.slices && !isRestoring && (
        <p className="text-xs text-text-secondary" role="status" data-testid="restore-set-result">
          {t('dataops.slices.set.result', {
            restored:
              lastRestore.slices.restored.map((index) => formatNumber(index)).join(', ') || '0',
            skipped:
              lastRestore.slices.skipped.map((index) => formatNumber(index)).join(', ') || '0',
          })}
        </p>
      )}
      {/* The masking a restore took back, once each value was read again, or
          the fields it still counts for, and why when that is known. */}
      {changedSaid.length > 0 && !isRestoring && (
        <p
          className="text-xs text-text-secondary"
          role="status"
          data-testid="restore-changed-since"
        >
          {changedSaid.join(' ')}
        </p>
      )}
      {maskingSaid.length > 0 && !isRestoring && (
        <p className="text-xs text-text-secondary" role="status" data-testid="restore-masking">
          {maskingSaid.join(' ')}
        </p>
      )}

      {/* What a restore of a Sync run's backup left as it is, changed since
          the run: listed, as the run's removal lists it, with how to put it
          back too. */}
      {lastRestore?.keptChanged && !isRestoring && (
        <p className="text-xs text-text-secondary" role="status" data-testid="restore-kept-changed">
          {lastRestore.keptChanged.runNotKept && `${t('dataops.restoreRunNotKept')} `}
          {t(
            lastRestore.keptChanged.whileMasking
              ? 'dataops.restoreKeptMaskingChanged'
              : 'dataops.restoreKeptChanged',
            {
              objects: lastRestore.keptChanged.objects
                .map((o) => `${o.objectApiName} ${formatNumber(o.count)}`)
                .join(', '),
              ids: namedIds(lastRestore.keptChanged.whileMasking?.recordIds ?? []),
            },
          )}
        </p>
      )}

      {/* What the org's automation set again as the restore wrote it: read
          again by Id, named by object and field, never counted as restored. */}
      {lastRestore?.notHeld && !isRestoring && (
        <p className="text-xs text-text-secondary" role="status" data-testid="restore-not-held">
          {t('dataops.restoreNotHeld', {
            objects: lastRestore.notHeld
              .map((o) => `${o.objectApiName} ${formatNumber(o.count)} (${o.fields.join(', ')})`)
              .join(', '),
          })}
        </p>
      )}

      {/* What it wrote in encrypted fields its user reads masked: a mask
          proves nothing of what the field holds, and nobody set it again. */}
      {lastRestore?.notReadBack && !isRestoring && (
        <p
          className="text-xs text-text-secondary"
          role="status"
          data-testid="restore-not-read-back"
        >
          {t('dataops.restoreNotReadBack', {
            objects: lastRestore.notReadBack
              .map((o) => `${o.objectApiName} ${formatNumber(o.count)} (${o.fields.join(', ')})`)
              .join(', '),
          })}
        </p>
      )}

      {lastRestore?.valuesRefused && !isRestoring && (
        <RestoreValuesRefused values={lastRestore.valuesRefused} />
      )}

      {/* With none, the way to take one: Create backup, beside the template
          on the Masking tab. */}
      {backups.length === 0 && sets.length === 0 && !isRestoring && (
        <EmptyState
          icon={<Icon name="save" />}
          title={orgName ? t('dataops.restoreEmpty', { org: orgName }) : t('dataops.noBackups')}
          description={t('dataops.restoreEmptyDesc')}
          {...(onCreateBackup
            ? { actionLabel: t('dataops.restoreCreateBackup'), onAction: onCreateBackup }
            : {})}
        />
      )}

      {backups.map((backup, place) => {
        const restorable = isRestorable(backup);
        const notHereId = `${questionId}-not-here-${backup.operationId}`;
        return (
          <div
            key={backup.operationId}
            ref={(entry) => {
              if (entry) entries.current.set(backup.operationId, entry);
              else entries.current.delete(backup.operationId);
            }}
            className="flex flex-col gap-2"
            data-testid={`backup-${backup.operationId}`}
          >
            <Card>
              <CardHeader
                // A backup records its timestamp, not a config id or a byte
                // size, so the header names the moment it was taken. A stored
                // timestamp that is not a date read "Invalid Date".
                title={takenAt(backup, t)}
                subtitle={t('common.recordCount', { count: backup.totalRecords })}
                action={
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    {backup.origin === 'sync' && (
                      <Badge data-testid={`restore-sync-badge-${backup.operationId}`}>
                        {t('dataops.restoreSyncBadge')}
                      </Badge>
                    )}
                    {isPartialBackup(backup) ? (
                      <Badge variant="warning" data-testid={`backup-status-${backup.operationId}`}>
                        {t('dataops.restorePartialBadge')}
                      </Badge>
                    ) : (
                      <Badge
                        variant={STATUS_VARIANT[backup.status]}
                        data-testid={`backup-status-${backup.operationId}`}
                      >
                        {t(STATUS_KEY[backup.status])}
                      </Badge>
                    )}
                    {/* Offered with the org it writes to named, never without. */}
                    {onRestore && orgName && restorable && (
                      <Button
                        variant="primary"
                        size="sm"
                        icon={<Icon name="discard" />}
                        onClick={() => {
                          setOptions(ASKED_NONE);
                          setAsking(backup.operationId);
                        }}
                        // None of its records on this host: the note says where they are.
                        disabled={isRestoring || isDeleting || backup.nothingHere === true}
                        aria-describedby={backup.nothingHere ? notHereId : undefined}
                        // The keyboard stays on the row while a deletion or a
                        // restore runs: a disabled button drops the focus.
                        focusableWhenDisabled
                        data-testid={`restore-btn-${backup.operationId}`}
                      >
                        {t('dataops.restore')}
                      </Button>
                    )}
                    {onExport && (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => onExport(backup.operationId)}
                        disabled={backup.nothingHere === true}
                        focusableWhenDisabled
                        aria-describedby={backup.nothingHere ? notHereId : undefined}
                        data-testid={`export-backup-${backup.operationId}`}
                      >
                        {t('dataops.exportBackup')}
                      </Button>
                    )}
                    {onDelete && (
                      <Button
                        ref={(button) => {
                          if (button) deleteButtons.current.set(backup.operationId, button);
                          else deleteButtons.current.delete(backup.operationId);
                        }}
                        variant="secondary"
                        size="sm"
                        onClick={() => setConfirming({ one: backup.operationId })}
                        disabled={isRestoring || isDeleting}
                        // It keeps the keyboard while the deletion it asked for runs.
                        focusableWhenDisabled
                        data-testid={`delete-backup-btn-${backup.operationId}`}
                      >
                        {t('dataops.backupDelete')}
                      </Button>
                    )}
                  </div>
                }
              />
              <CardBody>
                <BackupObjects backup={backup} />
                <NotHere
                  id={notHereId}
                  objects={backup.recordsNotHere}
                  nothing={backup.nothingHere}
                  className="mt-2"
                  data-testid={`backup-not-here-${backup.operationId}`}
                />
                {/* What a Sync run wrote over, kept for its removal, which
                    gives it back: listed among the org's backups, it said
                    nothing of whose it was. */}
                {backup.origin === 'sync' && (
                  <p
                    className="mt-2 text-xs text-text-secondary"
                    data-testid={`restore-sync-${backup.operationId}`}
                  >
                    {t('dataops.restoreSyncNote')}
                  </p>
                )}
                {/* Said before the click: a restore of it leaves the rest of
                    each object as it is now. */}
                {backup.partial && backup.origin !== 'sync' && (
                  <BackupPartialNote
                    backup={backup}
                    data-testid={`backup-partial-${backup.operationId}`}
                  />
                )}
                {/* A Sync run's is partial while the run writes, and stays so
                    when it was cut short: what it holds is what it kept by then. */}
                {backup.partial && backup.origin === 'sync' && (
                  <p
                    className="mt-2 text-xs text-status-warning"
                    role="note"
                    data-testid={`restore-sync-partial-${backup.operationId}`}
                  >
                    {t('dataops.restoreSyncPartial')}
                  </p>
                )}
                {/* Taken as a user without View All Data: it holds what that user saw. */}
                <ReadAsNotice
                  readAs={backup.readAs}
                  org={orgName ?? backup.orgId}
                  testId={`backup-read-as-${backup.operationId}`}
                  className="mt-2"
                />
                {/* A masking run's own: whether it left anything, read against it. */}
                {backup.masking && orgId && (
                  <div className="mt-2">
                    <BackupVerify orgId={orgId} backupId={backup.operationId} />
                  </div>
                )}
                <BackupNotes id={backup.operationId} objects={backup.objectResults} />
                <AwaitedNote
                  masking={backup.awaitedBy}
                  testId={`backup-awaited-${backup.operationId}`}
                />
              </CardBody>
            </Card>
            {onDelete &&
              confirming !== null &&
              confirming !== 'all' &&
              confirming.one === backup.operationId && (
                <DeleteQuestion
                  id={questionId}
                  confirmLabel={t('dataops.backupDelete')}
                  // A Sync run's: its removal gives these values back, and
                  // once the backup is deleted it no longer can.
                  question={
                    backup.nothingHere
                      ? t('dataops.notHere.deleteConfirm')
                      : backup.origin === 'sync'
                        ? t('dataops.backupDeleteConfirmSync', { date: takenAt(backup, t) })
                        : t('dataops.backupDeleteConfirm')
                  }
                  {...(backup.awaitedBy ? { awaitedBy: [backup.awaitedBy] } : {})}
                  onConfirm={(accord) => {
                    const opener = deleteButtons.current.get(backup.operationId) ?? null;
                    afterDelete.current = { gone: [backup.operationId], place, opener };
                    answered(opener);
                    onDelete(backup.operationId, accord);
                  }}
                  onCancel={() => answered(deleteButtons.current.get(backup.operationId))}
                />
              )}
          </div>
        );
      })}

      {/* A set of slices, one row whatever its slices: restored whole, or a
          slice at a time, and deleted whole. Opened from a masking run's
          result, it shows its slices. */}
      {sets.map((set) => (
        <div
          key={set.setId}
          ref={(entry) => {
            if (entry) entries.current.set(set.setId, entry);
            else entries.current.delete(set.setId);
          }}
        >
          <SliceSetRow
            set={set}
            expanded={toggled[set.setId] ?? openedId === set.setId}
            onToggle={() =>
              setToggled((was) => ({
                ...was,
                [set.setId]: !(was[set.setId] ?? openedId === set.setId),
              }))
            }
            {...(onRestoreSet && orgName
              ? {
                  onRestore: (slices?: number[]) => {
                    setOptions(ASKED_NONE);
                    setAskingSet({ setId: set.setId, ...(slices ? { slices } : {}) });
                  },
                }
              : {})}
            {...(onDelete
              ? { onDelete: (accord: DeletionAccord) => onDelete(set.setId, accord) }
              : {})}
            busy={isRestoring || isDeleting}
          />
          {/* Taken in slices as a user without View All Data: it holds what that user saw. */}
          <ReadAsNotice
            readAs={set.readAs}
            org={orgName ?? set.orgId}
            testId={`backup-set-read-as-${set.setId}`}
            className="mt-2"
          />
          {set.kind === 'masking' && orgId && (
            <div className="mt-2">
              <BackupVerify orgId={orgId} backupId={set.setId} />
            </div>
          )}
        </div>
      ))}

      {/* The org's backups, on this machine, all at once: what a person's
          erasure or the org's masking leaves in clear in each of them. */}
      {onDeleteAll && backups.length + sets.length > 0 && !isRestoring && (
        <div className="flex flex-col items-start gap-2 border-t border-subtle pt-3">
          <Button
            ref={deleteAllButton}
            variant="secondary"
            size="sm"
            onClick={() => setConfirming('all')}
            disabled={isDeleting}
            // It keeps the keyboard while the deletion it asked for runs.
            focusableWhenDisabled
            data-testid="delete-all-backups-btn"
          >
            {t('dataops.backupDeleteAll')}
          </Button>
          {confirming === 'all' && (
            <DeleteQuestion
              id={questionId}
              confirmLabel={t('dataops.backupDeleteAll')}
              question={[
                t('dataops.backupDeleteAllConfirm', { count: backups.length + sets.length }),
                ...(elsewhere > 0 ? [t('dataops.notHere.deleteAll', { count: elsewhere })] : []),
              ].join(' ')}
              awaitedBy={[...backups, ...sets].flatMap(({ awaitedBy }) => awaitedBy ?? [])}
              onConfirm={(accord) => {
                afterDelete.current = {
                  gone: [...backups.map((b) => b.operationId), ...sets.map((s) => s.setId)],
                  place: 0,
                  opener: deleteAllButton.current,
                };
                answered(deleteAllButton.current);
                onDeleteAll(accord);
              }}
              onCancel={() => answered(deleteAllButton.current)}
            />
          )}
        </div>
      )}

      {/* Nothing is sent before the yes: the org, what each object of the
          backup holds, how the restore writes, and what it writes over,
          whoever wrote it. Production Guard still asks on a production org. */}
      {onRestore && orgName && (
        <DangerConfirm
          open={askedBackup !== undefined}
          variant="warning"
          onClose={closeQuestion}
          onConfirm={() => {
            const asked = options;
            const given = accord;
            closeQuestion();
            // Confirmed once what the org runs was listed below: what fires
            // is accepted, the emails as their box says.
            if (askedBackup && orgId) onRestore(askedBackup.operationId, asked, given);
            else if (askedBackup) onRestore(askedBackup.operationId, asked);
          }}
          {...heldBy(backupErased.held)}
          title={
            askedBackup
              ? t('dataops.restoreConfirm.title', { org: orgName, date: takenAt(askedBackup, t) })
              : ''
          }
          description={askedBackup ? restoreSentence(askedBackup, options.includeChanged, t) : ''}
          confirmLabel={t('dataops.restoreConfirm.confirm', { org: orgName })}
        >
          {askedBackup && (
            <div className="flex flex-col gap-1" data-testid="restore-confirm-objects">
              <p>{t('dataops.restoreConfirm.objects')}</p>
              <ul className="list-disc pl-4">
                {askedBackup.objectResults.map((o) => (
                  <li key={o.objectApiName}>
                    {withColon(o.objectApiName)}{' '}
                    {t('common.recordCountFormatted', {
                      count: o.recordCount,
                      formatted: formatNumber(o.recordCount),
                    })}
                  </li>
                ))}
              </ul>
              {/* A restore of a partial backup leaves the rest of each object
                  as it is: said where the restore is asked. */}
              {isPartialBackup(askedBackup) && <p>{t('dataops.backupPartialLead')}</p>}
            </div>
          )}
          {/* How the restore writes, asked with it: a restore writes only
              what changed since the backup — a backup of 12 000 contacts,
              three of them changed, was written back whole — and a Sync run's
              backup is restored as removing the run gives its values back,
              leaving a record changed or deleted since unless asked. */}
          {askedBackup && (
            <div className="flex flex-col gap-2" data-testid="restore-confirm-options">
              {rewriteAllBox}
              {(askedBackup.origin === 'sync' || askedBackup.changedAsItWrote !== undefined) &&
                includeChangedBox(
                  askedBackup.operationId,
                  askedBackup.origin === 'sync'
                    ? t('dataops.restoreIncludeChanged')
                    : t('dataops.restoreIncludeMaskingChanged'),
                )}
            </div>
          )}
          {backupErased.box}
          {askedBackup && orgId && (
            <DataOpsAutomation
              orgId={orgId}
              org={orgName}
              act="restore"
              objects={askedBackup.objectResults.map((o) => ({
                objectApiName: o.objectApiName,
                records: o.recordCount,
              }))}
              accord={accord}
              onAccordChange={setAccord}
              onHeld={setAutomationHeld}
            />
          )}
        </DangerConfirm>
      )}

      {/* A set's restore asks as a backup's does: the org, what each object
          gets back, what it costs, and what the org runs as it writes. */}
      {onRestoreSet && orgName && (
        <DangerConfirm
          open={askedSet !== undefined}
          variant="warning"
          onClose={closeQuestion}
          onConfirm={() => {
            const asked = askingSet;
            const how: SetRestoreOptions = {
              rewriteAll: options.rewriteAll,
              ...(options.includeChanged ? { includeChanged: true } : {}),
              ...(options.erasedShownAt !== undefined
                ? { erasedShownAt: options.erasedShownAt }
                : {}),
            };
            const given = accord;
            closeQuestion();
            if (!askedSet || !asked) return;
            if (orgId) onRestoreSet(askedSet.setId, asked.slices, how, given);
            else onRestoreSet(askedSet.setId, asked.slices, how);
          }}
          {...heldBy(setErased.held)}
          title={
            askedSet
              ? askingSet?.slices?.length === 1
                ? t('dataops.slices.set.confirmTitleSlice', {
                    index: formatNumber(askingSet.slices[0]),
                    org: orgName,
                    date:
                      formatStoredDate(askedSet.startedAt, (d) => d.toLocaleString(uiLocale())) ??
                      t('common.dateUnknown'),
                  })
                : t('dataops.slices.set.confirmTitleAll', {
                    org: orgName,
                    date:
                      formatStoredDate(askedSet.startedAt, (d) => d.toLocaleString(uiLocale())) ??
                      t('common.dateUnknown'),
                  })
              : ''
          }
          description={
            askedSet
              ? withLeft(
                  t('dataops.slices.set.confirmDescription'),
                  askedSet,
                  options.includeChanged,
                  t,
                )
              : ''
          }
          confirmLabel={t('dataops.restoreConfirm.confirm', { org: orgName })}
        >
          {askedSet && (
            <div className="flex flex-col gap-1" data-testid="restore-set-confirm-objects">
              <p>{t('dataops.restoreConfirm.objects')}</p>
              <ul className="list-disc pl-4">
                {askedObjects.map((o) => (
                  <li key={o.objectApiName}>
                    {withColon(o.objectApiName)}{' '}
                    {t('common.recordCountFormatted', {
                      count: o.records,
                      formatted: formatNumber(o.records),
                    })}
                  </li>
                ))}
              </ul>
              <p data-testid="restore-set-cost">
                {t('dataops.slices.set.cost', {
                  requests: formatNumber(setRestoreRequests(askedSlices, options.rewriteAll)),
                })}
              </p>
            </div>
          )}
          {askedSet && rewriteAllBox}
          {askedSet?.changedAsItWrote !== undefined &&
            includeChangedBox(askedSet.setId, t('dataops.restoreIncludeMaskingChanged'))}
          {setErased.box}
          {askedSet && orgId && (
            <DataOpsAutomation
              orgId={orgId}
              org={orgName}
              act="restore"
              objects={askedObjects}
              accord={accord}
              onAccordChange={setAccord}
              onHeld={setAutomationHeld}
            />
          )}
        </DangerConfirm>
      )}
    </div>
  );
};
