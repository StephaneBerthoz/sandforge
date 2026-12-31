/**
 * The backups DataOps keeps on this machine, from the day one is taken to the
 * day it goes.
 */

import {
  SLICE_REFUSAL,
  type BackupObjectHeld,
  type BackupSummary,
  type LocalCopiesFound,
  type MaskingWaiting,
  type ReadAs,
} from '@sandforge/shared';

import type { SaveDialogAdapter } from '../../adapters/fs/SaveDialogAdapter.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { BackupRecord, BackupRecordStore } from '../../modules/dataops/BackupRecordStore.js';
import { sameAuditOrg } from '../../modules/audit/auditOrgKeys.js';
import { MaskingCheckpointStore } from '../../modules/dataops/MaskingCheckpointStore.js';
import { writeBackupDocument } from '../../modules/dataops/backupDocument.js';
import { notesOf } from '../../modules/dataops/backupNotes.js';
import { backupMaxAgeDays } from '../../modules/dataops/backupRetention.js';
import {
  awaitedRefusal,
  leftForMasking,
  type BackupsAwaited,
} from '../../modules/dataops/backupsAwaited.js';
import { changedAsMaskedListed } from '../../modules/dataops/changedAsMasked.js';
import { dataChangeOrgOfRegistry } from '../../modules/dataops/dataChangesKept.js';
import { KeptRows } from '../../modules/dataops/keptRows.js';
import {
  countKept,
  sinceSideOf,
  type ChangedSinceCount,
  type LeftShort,
  type SinceLine,
} from '../../modules/dataops/keptSince.js';
import { journalRootOf, orgNamesOf, readLocalCopies } from '../../modules/dataops/localCopies.js';
import {
  maskingListedOf,
  type MaskingOfSnapshot,
} from '../../modules/dataops/maskingVerification.js';
import {
  notHereListed,
  recordsGoneOf,
  recordsGoneRefusal,
  slicesGoneOf,
  slicesNotHereListed,
} from '../../modules/dataops/recordsGone.js';
import { mergedById } from '../../modules/dataops/restoreDiff.js';
import { erasedListedOf, erasuresOf } from '../../modules/dataops/restoreErasure.js';
import {
  BackupSetStore,
  backupSetSummaryOf,
  type BackupSet,
} from '../../modules/dataops/slices/backupSet.js';
import { refusedSideOf } from '../../modules/dataops/slices/refusedRows.js';
import type { RunKeyStore } from '../../modules/dataops/slices/runKeyStore.js';
import { UnlistedBackups } from '../../modules/dataops/unlistedBackups.js';
import {
  dataOpsBackupDeletePayloadSchema,
  dataOpsBackupExportPayloadSchema,
  dataOpsBackupListPayloadSchema,
  dataOpsCopiesPayloadSchema,
  validatePayload,
} from '../validatePayload.js';
import { answerBackupExport } from './backupExportAnswer.js';
import type { DomainHandler, HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { buildResponse, sendHandlerError } from './HandlerTypes.js';

/** Rows a restore reads of a backup, and upserts, at a time: the most one REST collection takes. */
export const RESTORE_BATCH_SIZE = 200;

/** A backup that keeps nothing here of an object. */
const NO_RECORDS: AsyncIterable<BackupRecord[]> = { async *[Symbol.asyncIterator]() {} };

/**
 * How long the newest file of a backup with no metadata must have gone
 * unwritten before its files are removed (`BackupRecordStore.sweep`). A
 * backup under way in another window writes a page every few seconds, and
 * the metadata it saves when it ends reaches this window through the state
 * the windows share, after its files: a day leaves both far behind, and a
 * crashed backup's pages go the next day.
 */
const ORPHAN_BACKUP_AGE_MS = 24 * 60 * 60_000;

/** One day, in milliseconds. */
const DAY_MS = 24 * 60 * 60_000;

/**
 * When the retention first ran on this machine. A backup taken before is kept
 * until the user deletes it: it is the safety net of a masking run or an
 * erasure they made before the retention existed, and deleting it on the
 * first start after an upgrade would take it away without their asking.
 * Not under `backup:`, whose keys are backups' metadata.
 */
const BACKUP_RETENTION_SINCE_KEY = 'backupRetention:since';

/** The code a deletion refused while a backup or a restore of the org runs carries. */
export const BACKUP_BUSY = 'BACKUP_BUSY';

/** A backup the retention removed, or left for a masking (`setExpiryListener`). */
export interface BackupExpired {
  operationId: string;
  /** The retention it reached, in days; absent of one past the number kept of its org. */
  days?: number;
  takenAt?: string;
  /** Set for one left all the same: the masking that did not end and reads it to go on. */
  awaitedBy?: MaskingWaiting;
  /** The org one left is of, as the store names it. */
  orgId?: string;
  /** Set for the backup of a Sync run: the run whose removal no longer puts its values back. */
  syncRunId?: string;
}

/** What a backup's listing says of the masking that reads it to go on; nothing when none does. */
function awaitedListed(awaitedBy: MaskingWaiting | undefined): { awaitedBy?: MaskingWaiting } {
  return awaitedBy ? { awaitedBy } : {};
}

/** A backup's metadata, as `takeBackup` writes it into the config store, older ones included. */
export interface BackupMeta {
  operationId?: string;
  orgId?: string;
  /** Absent from backups taken before it was recorded. */
  organizationId?: string;
  objects?: BackupObjectHeld[];
  /** True when any object stopped with the object holding more, or was never read. */
  partial?: boolean;
  /** `failed` when the read failed part-way and the backup keeps the rows read before; absent otherwise. */
  status?: 'failed';
  /** The cap of rows per object the backup read with; absent from backups taken before it. */
  cap?: number;
  /** When its read began; `timestamp`, once it ended. Absent from backups taken before it was kept. */
  readFrom?: string;
  timestamp?: string;
  totalRecords?: number;
  /**
   * Set on the backup a Sync run keeps of what it writes over
   * (`syncOverwrites`), with the run it is of: the values its removal gives
   * back. `checkpoint` on the snapshot a checkpoint holds, in the
   * checkpoint's own folder, which lives as long as the checkpoint does:
   * neither the count of backups per org nor their age removes it. `slice`
   * on a slice of a set (`setId`), which goes with its set alone, whatever
   * the count of backups. Absent from a DataOps backup.
   */
  origin?: 'sync' | 'checkpoint' | 'slice';
  runId?: string;
  /** Of a slice, its set. */
  setId?: string;
  /** Of a slice, its number in the set and its bounds. */
  slice?: { index: number; afterId?: string; lastId?: string; size: number };
  /**
   * Of the snapshot a masking run takes before its first write: the run, its
   * template and each field it masks with the method, what a verification
   * of the masking compares and attests. Never a salt.
   */
  masking?: MaskingOfSnapshot;
  /** Of that snapshot too, the records someone changed as the run wrote (`changedAsMasked.ts`). */
  changedAsItWrote?: string[];
  /** Whether the user it read the org as held View All Data (`readAs.ts`). */
  readAs?: ReadAs;
}

/**
 * One object of a backup as its answer, its metadata and the listing all say
 * it: whether it holds fewer rows than the object had, always said — `false`
 * for an object read whole — and why, only when it does.
 *
 * Read with a tool that names every key it is asked for, the answer of a
 * backup of a large sandbox said `truncated: null` and `stoppedAt: null` for
 * an object read whole: the answer left `truncated` out where the metadata
 * said `false`, and a backup kept before the flag was recorded lists none.
 */
export function heldOf(o: BackupObjectHeld): BackupObjectHeld & { truncated: boolean } {
  return {
    objectApiName: o.objectApiName,
    recordCount: o.recordCount,
    truncated: o.truncated === true,
    ...(o.orgCount !== undefined ? { orgCount: o.orgCount } : {}),
    ...(o.stoppedAt ? { stoppedAt: o.stoppedAt } : {}),
    ...notesOf(o),
    ...(o.where ? { where: o.where } : {}),
  };
}

/** Message types the backups kept answer. */
const BACKUPS_KEPT_TYPES = new Set([
  'backup:list',
  'backup:export',
  'backup:delete',
  'dataops:copies',
]);

/** What holds the backups kept, and what holds a deletion off them. */
export interface BackupsHeld {
  /** The files of their records; none in a host without a storage path, which keeps them in the config store. */
  records(): BackupRecordStore | undefined;
  /** Where the key of each masking run in slices is kept until its set ends. */
  runKeys(): RunKeyStore | undefined;
  /** The backups of an org that maskings which did not end read to go on. */
  awaited(orgId: string): BackupsAwaited;
  /** Whether a backup or a restore of the org is running in this window. */
  busy(orgId: string): boolean;
  /** Whether what is said names a command line's flags rather than the page's boxes. */
  onCommandLine(): boolean;
  /** Why the org's backups are held off now: a masking run in slices, or what the caller says otherwise. */
  busyMessage(orgId: string, otherwise: string): string;
}

/**
 * The backups kept on this machine once they are taken: listed, exported and
 * deleted from the page, read a batch at a time by a restore, and let go by
 * their number, by their age, and when they were never finished. What takes
 * one, and what puts one back, is `DataOpsHandler`.
 *
 * Nothing here asks an org anything.
 */
export class DataOpsBackupsHandler implements DomainHandler {
  /**
   * The snapshots whose files are on disk and that no list names, one being
   * taken first: what the sweep goes by.
   */
  readonly unlisted = new UnlistedBackups(() => this.deps.configStore);

  /** Told of each backup the retention removes: see {@link setExpiryListener}. */
  private expiryListener?: (expired: BackupExpired) => void;

  /** The records of a backup, wherever it keeps them. */
  private readonly rows = new KeptRows({ get: (key) => this.deps.configStore.get(key) }, () =>
    this.held.records(),
  );

  /**
   * @param deps - Injected handler dependencies.
   * @param held - Where the backups are, and what holds them off.
   * @param saveDialog - Where an export of a backup is written: a file the user picks.
   */
  constructor(
    private readonly deps: HandlerDeps,
    private readonly held: BackupsHeld,
    private readonly saveDialog: Pick<SaveDialogAdapter, 'saveStream'>,
  ) {}

  /** Whether a message is one this handler answers. */
  takes(type: string): boolean {
    return BACKUPS_KEPT_TYPES.has(type);
  }

  /** Answer what the page asks of the backups kept; any other message is not this handler's. */
  async handle(msg: InboundRequest): Promise<boolean> {
    if (!this.takes(msg.type)) return false;
    switch (msg.type) {
      case 'backup:list':
        await this.list(msg);
        return true;
      case 'backup:export':
        await this.export(msg);
        return true;
      case 'backup:delete':
        await this.delete(msg);
        return true;
      default:
        await this.localCopies(msg);
        return true;
    }
  }

  /** The manifests of the sets of slices, beside the backups' metadata. */
  private get sliceSets(): BackupSetStore {
    return new BackupSetStore(this.deps.configStore);
  }

  /**
   * Told of each backup the retention removes, as it removes it, and of each
   * it leaves for a masking: the command lines say every one on stderr, a Sync
   * run's named, where the extension's log alone said it.
   */
  setExpiryListener(listener: (expired: BackupExpired) => void): void {
    this.expiryListener = listener;
  }

  /**
   * Remove the files of the backups this store began and never listed — a
   * window closed or crashed in the middle of one — once no window has written
   * to them for {@link ORPHAN_BACKUP_AGE_MS}. No listing shows them, no restore
   * reads them, and the retention, which goes by metadata, never removed them.
   * Those of another store over the same folder are left alone.
   *
   * Run when the store is given, as the extension starts, and after each
   * backup's retention. Housekeeping: a failure is logged, never reported.
   *
   * @param now - The time now, in milliseconds since the epoch.
   */
  async sweep(now: number = Date.now()): Promise<void> {
    await this.expire(now);
    const store = this.held.records();
    if (!store) return;
    try {
      const removed = await this.unlisted.sweep(store, ORPHAN_BACKUP_AGE_MS, now);
      if (removed.length > 0) {
        this.deps.log(
          `[INFO] Deleted ${removed.length} backup file(s) whose backup never saved its metadata: ` +
            removed.join(', '),
        );
      }
    } catch (err: unknown) {
      this.deps.log(
        `[WARN] the files of backups that never saved their metadata were not deleted: ` +
          extractErrorMessage(err),
      );
    }
  }

  /**
   * Remove the backups taken more than `sandforge.backup.maxAgeDays` days ago,
   * every org's, the files of their records with them; 0 keeps them all. A
   * backup of an org a backup or a restore is running on is left for the next
   * sweep, and one whose time is not known is kept. One that a masking which
   * did not end reads to go on is left too, and said, until it ends or is
   * given up: gone, what that masking left would never be masked by a resume.
   *
   * Run with the sweep of files left without metadata: as the extension
   * starts, and after each backup's retention. Housekeeping: a failure is
   * logged, never reported.
   */
  private async expire(now: number): Promise<void> {
    const days = backupMaxAgeDays(this.deps.services);
    if (days <= 0) return;
    const takenBefore = now - days * DAY_MS;
    const removed = this.held.records()?.readOnly ? 'A run would delete' : 'Deleted';
    try {
      const since = this.retentionSince(now);
      const leaves = this.leavesOnce();
      for (const key of this.metaKeys()) {
        const meta = this.deps.configStore.get<BackupMeta>(key);
        const taken = Date.parse(meta?.timestamp ?? '');
        if (!Number.isFinite(taken) || taken >= takenBefore) continue;
        if (taken < since) continue;
        // A checkpoint's snapshot lives as long as its checkpoint, which may
        // be kept until its owner deletes it. A slice goes with its set, below.
        if (meta?.origin === 'checkpoint' || meta?.origin === 'slice') continue;
        if (meta?.orgId !== undefined && this.held.busy(meta.orgId)) continue;
        const operationId = key.slice('backup:'.length);
        if (leaves(meta?.orgId, { operationId, days, takenAt: meta?.timestamp })) continue;
        await this.remove(key);
        // A Sync run's is named: what that run wrote over is no longer put
        // back by its removal, whose card says so from now on.
        const ofRun =
          meta?.origin === 'sync'
            ? ` — the values the Sync run ${meta.runId ?? '(unknown)'} wrote over, which ` +
              'the removal of that run no longer puts back'
            : '';
        this.deps.log(
          `[INFO] ${removed} backup ${key}: taken more than ${days} day(s) ago${ofRun}`,
        );
        this.expiryListener?.({
          operationId,
          days,
          ...(meta?.timestamp !== undefined ? { takenAt: meta.timestamp } : {}),
          ...(meta?.origin === 'sync' ? { syncRunId: meta.runId ?? '' } : {}),
        });
      }
      // A set of slices goes whole, by when it last moved: its slices, its
      // manifest and its key together. One left open that no resume carries
      // on goes too — the retention keeps people's values no longer than it
      // says — and its run is over.
      for (const set of this.sliceSets.list()) {
        const moved = Date.parse(set.lastActivityAt);
        if (!Number.isFinite(moved) || moved >= takenBefore || moved < since) continue;
        if (this.held.busy(set.orgId)) continue;
        if (leaves(set.orgId, { operationId: set.setId, days, takenAt: set.startedAt })) continue;
        await this.removeSet(set);
        this.deps.log(
          `[INFO] ${removed} set of slices ${set.setId}: last moved more than ${days} day(s) ago` +
            (set.state === 'open' ? ', its run left open and now over' : ''),
        );
        this.expiryListener?.({ operationId: set.setId, days, takenAt: set.startedAt });
      }
    } catch (err: unknown) {
      this.deps.log(
        `[WARN] the backups past their age were not deleted: ${extractErrorMessage(err)}`,
      );
    }
  }

  /**
   * Whether the retention leaves a backup past it for a masking that did not
   * end, which is then said. What waits on each org is read once.
   */
  private leavesOnce(): (orgId: string | undefined, past: BackupExpired) => boolean {
    const read = new Map<string, BackupsAwaited>();
    return (orgId, past) => {
      if (orgId === undefined) return false;
      const awaited = read.get(orgId) ?? this.held.awaited(orgId);
      read.set(orgId, awaited);
      const awaitedBy = awaited.get(past.operationId);
      if (!awaitedBy) return false;
      const what = awaitedBy.setId !== undefined ? 'set of slices' : 'backup';
      this.deps.log(`[INFO] ${leftForMasking(`${what} ${past.operationId}`, awaitedBy)}`);
      this.expiryListener?.({ ...past, awaitedBy, orgId });
      return true;
    };
  }

  /**
   * Remove a set of slices: each slice's snapshot and the ids the org
   * refused beside it, then the manifest, the key, and the checkpoint of a
   * masking run left open.
   */
  private async removeSet(set: BackupSet): Promise<void> {
    for (const entry of set.objects) {
      for (const slice of entry.slices) {
        await this.remove(`backup:${slice.snapshotId}`);
        const side = refusedSideOf(entry.objectApiName);
        const refused = await this.held.records()?.delete(slice.snapshotId, side);
        if (refused === 'left') this.unlisted.note(slice.snapshotId);
      }
    }
    this.sliceSets.delete(set.setId);
    if (set.kind === 'masking' && set.state === 'open' && set.templateId !== undefined) {
      const { orgId, templateId, setId } = set;
      new MaskingCheckpointStore(this.deps.configStore).clearSet({ orgId, templateId, setId });
    }
    await this.held
      .runKeys()
      ?.delete(set.setId)
      .catch((err: unknown) => {
        this.deps.log(
          `[WARN] the key of set ${set.setId} was not deleted: ${extractErrorMessage(err)}`,
        );
      });
  }

  /**
   * When the retention first ran here, written the first time it runs: the
   * retention takes only the backups taken since.
   */
  private retentionSince(now: number): number {
    const kept = Date.parse(this.deps.configStore.get<string>(BACKUP_RETENTION_SINCE_KEY) ?? '');
    if (Number.isFinite(kept)) return kept;
    this.deps.configStore.set(BACKUP_RETENTION_SINCE_KEY, new Date(now).toISOString());
    return now;
  }

  /** Whether a snapshot or a set is kept, by its id. */
  private keeps(id: string): boolean {
    return this.deps.configStore.has(`backup:${id}`) || this.sliceSets.get(id) !== undefined;
  }

  /** The metadata keys of every backup kept: `backup:<id>`, never `backup:<id>:<object>`. */
  private metaKeys(): string[] {
    return this.deps.configStore
      .getKeysByPrefix('backup:')
      .filter((key) => !key.slice('backup:'.length).includes(':'));
  }

  /**
   * Remove one backup: its record files, or its records in the config store,
   * as backups were kept before the files; then its metadata. A file that was
   * not removed here, or was not found here, is noted first: the sweep looks
   * for it from then on.
   *
   * @param metaKey - Its metadata key, `backup:<operationId>`.
   */
  async remove(metaKey: string): Promise<void> {
    const meta = this.deps.configStore.get<{ objects?: Array<{ objectApiName: string }> }>(metaKey);
    const objects = meta?.objects ?? [];
    const operationId = metaKey.slice('backup:'.length);
    let whole = true;
    for (const obj of objects) {
      const inList = this.deps.configStore.delete(`${metaKey}:${obj.objectApiName}`);
      this.deps.configStore.delete(`${metaKey}:${sinceSideOf(obj.objectApiName)}`);
      const removed = await this.held.records()?.delete(operationId, obj.objectApiName);
      if (!inList && removed !== 'removed') whole = false;
    }
    if (!whole) this.unlisted.note(operationId);
    this.deps.configStore.delete(metaKey);
  }

  /**
   * `backup:delete`: delete the backups of an org the page names, or every one
   * of them. Nothing in the panel deleted one: a backup taken before a
   * masking run or a person's erasure kept their values in clear on this
   * machine until ten newer ones pushed it out, and outlived the org's
   * disconnection. Refused while a backup or a restore of the org runs, which
   * reads or writes the files it would delete, and until it accepts it when a
   * masking that did not end reads one of them to go on (`backupsAwaited.ts`).
   */
  private async delete(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      dataOpsBackupDeletePayloadSchema,
      msg,
      'dataops:error',
      this.deps,
    );
    if (!parsed) return;
    if (this.held.busy(parsed.orgId)) {
      sendHandlerError(
        this.deps,
        'backup:delete',
        'dataops:error',
        msg,
        new Error(
          this.held.busyMessage(
            parsed.orgId,
            `A backup or rollback operation is already running for org ${parsed.orgId}. ` +
              'Delete its backups once it has ended.',
          ),
        ),
        { code: BACKUP_BUSY },
      );
      return;
    }
    const named = parsed.operationIds ? new Set(parsed.operationIds) : undefined;
    // A slice is deleted with its set, which holds the way back of each of
    // its slices: deleted alone, it would leave a set that restores part of
    // what its run masked, and says it restores it all.
    for (const operationId of named ?? []) {
      const meta = this.deps.configStore.get<BackupMeta>(`backup:${operationId}`);
      if (meta?.origin !== 'slice' || meta.orgId !== parsed.orgId) continue;
      sendHandlerError(
        this.deps,
        'backup:delete',
        'dataops:error',
        msg,
        new Error(
          `Backup ${operationId} is slice ${meta.slice?.index ?? '?'} of set ${meta.setId ?? '?'}: ` +
            'a slice is deleted with its set, which holds the way back of every slice. Delete ' +
            `set ${meta.setId ?? '?'} to delete it. Nothing was deleted.`,
        ),
        { code: SLICE_REFUSAL.deleteAlone },
      );
      return;
    }
    const deleted: string[] = [];
    try {
      const awaitedBy = [...this.held.awaited(parsed.orgId)]
        .filter(([id]) => (named ? named.has(id) : this.keeps(id)))
        .map(([, masking]) => masking);
      const writing = awaitedBy.some((one) => one.goesOn);
      if (awaitedBy.length > 0 && (writing || !parsed.acceptWaitingMasking)) {
        const { code, message } = awaitedRefusal(awaitedBy, this.held.onCommandLine());
        const extraPayload = { awaitedBy };
        const refusal = new Error(message);
        sendHandlerError(this.deps, 'backup:delete', 'dataops:error', msg, refusal, {
          code,
          extraPayload,
        });
        return;
      }
      for (const key of this.metaKeys()) {
        const meta = this.deps.configStore.get<BackupMeta>(key);
        if (meta?.orgId !== parsed.orgId) continue;
        if (meta.origin === 'slice') continue;
        const operationId = meta.operationId ?? key.slice('backup:'.length);
        if (named && !named.has(operationId)) continue;
        await this.remove(key);
        deleted.push(operationId);
      }
      for (const set of this.sliceSets.list(parsed.orgId)) {
        if (named && !named.has(set.setId)) continue;
        await this.removeSet(set);
        deleted.push(set.setId);
      }
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'backup:delete', 'dataops:error', msg, err);
      return;
    }
    this.deps.log(`[INFO] Deleted ${deleted.length} backup(s) of org ${parsed.orgId}`);
    const response = buildResponse(this.deps, msg, 'backup:delete:result', {
      orgId: parsed.orgId,
      deleted,
    });
    this.deps.broker.postToWebview(response);
    this.deps.log(`[TX] ${response.type} id=${response.id} deleted=${deleted.length}`);
  }

  /** Prune the org's backups past the retention, logging rather than failing a backup kept. */
  async pruneAfter(orgId: string): Promise<void> {
    try {
      await this.prune(orgId);
    } catch (pruneErr: unknown) {
      this.deps.log(
        `[WARN] backup retention failed after the snapshot was written: ${extractErrorMessage(pruneErr)}`,
      );
    }
    void this.sweep();
  }

  /**
   * Answer `backup:list` with the backups persisted for one org.
   *
   * The DataOps page has always listened on `backup:list:result`, but the
   * request type was declared in no Zod member, so the broker rejected the
   * message before any handler saw it: the list was permanently empty, the KPI
   * row read 0, Restore had nothing to select, and the query eventually timed
   * out into an error banner.
   *
   * Key partitioning mirrors `prune`: meta keys are `backup:<operationId>`,
   * record keys are `backup:<operationId>:<objectApiName>`.
   */
  private async list(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(dataOpsBackupListPayloadSchema, msg, 'dataops:error', this.deps);
    if (!parsed) return;

    // The erasures kept for the org, read once: each backup and set says
    // those its restore would undo, which its question then asks about.
    const known = dataChangeOrgOfRegistry(this.deps, parsed.orgId);
    const erasures = await erasuresOf([known.registered, known.refreshed]).catch((err: unknown) => {
      this.deps.log(
        `[WARN] backup:list: the erasures kept for ${parsed.orgId} were not read: ` +
          extractErrorMessage(err),
      );
      return [];
    });
    // Listed on every host, its records on the one where it was taken: said of each.
    const gone = await recordsGoneOf(this.deps.configStore, this.held.records());
    const awaited = this.held.awaited(parsed.orgId);
    const backups: BackupSummary[] = [];
    for (const key of this.deps.configStore.getKeysByPrefix('backup:')) {
      if (key.slice('backup:'.length).includes(':')) continue;
      const meta = this.deps.configStore.get<BackupMeta>(key);
      if (!meta || meta.orgId !== parsed.orgId) continue;
      // A slice is listed with its set, one entry whatever its slices.
      if (meta.origin === 'slice') continue;
      backups.push({
        operationId: meta.operationId ?? key.slice('backup:'.length),
        orgId: meta.orgId,
        timestamp: meta.timestamp ?? '',
        totalRecords: meta.totalRecords ?? 0,
        // Byte size is not recorded at backup time; reporting 0 is honest,
        // where a computed guess would not be.
        totalSize: 0,
        // A meta record only exists once the backup has been written, so a
        // listed backup is a completed one — or one whose read failed
        // part-way, which keeps the rows read before and says it failed.
        status: meta.status === 'failed' ? 'failed' : 'completed',
        // Run for real, a backup of 1 220 contacts on a Developer Edition
        // read 500 and was listed as complete: the snapshot knew, the list
        // did not say.
        objectResults: (meta.objects ?? []).map(heldOf),
        ...(meta.partial ? { partial: true } : {}),
        // A Sync run's, which the Backups tab says: removing the run gives it back.
        ...(meta.origin === 'sync' ? { origin: 'sync' as const } : {}),
        // A masking run's, which the Backups tab offers to verify.
        ...maskingListedOf(key.slice('backup:'.length), meta),
        ...changedAsMaskedListed(meta),
        ...(meta.readAs ? { readAs: meta.readAs } : {}),
        ...awaitedListed(awaited.get(key.slice('backup:'.length))),
        ...notHereListed(gone.get(key.slice('backup:'.length))),
        ...erasedListedOf(
          erasures,
          meta.timestamp,
          (meta.objects ?? []).map((o) => o.objectApiName),
        ),
      });
    }
    // Newest first — the list is a history, and the most recent restore point
    // is the one a user reaches for.
    backups.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
    const sets = this.sliceSets
      .list(parsed.orgId)
      .map((set) => ({
        ...backupSetSummaryOf(set),
        ...awaitedListed(awaited.get(set.setId)),
        ...slicesNotHereListed(slicesGoneOf(set, gone)),
        ...erasedListedOf(
          erasures,
          set.startedAt,
          set.objects.map((o) => o.objectApiName),
        ),
      }))
      .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));

    const response = buildResponse(this.deps, msg, 'backup:list:result', {
      backups,
      ...(sets.length > 0 ? { sets } : {}),
    });
    this.deps.broker.postToWebview(response);
    this.deps.log(`[TX] ${response.type} id=${response.id} count=${backups.length}`);
  }

  /**
   * `dataops:copies`: what this machine keeps in clear of an org's records —
   * the panel's backups, the command line's snapshots, an environment's mask
   * snapshots, the checkpoints and their rewinds' journals — read from its
   * stores alone, no org asked. An erasure and a verified masking ask it for
   * the copies taken before them that hold the values they wrote over.
   */
  private async localCopies(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(dataOpsCopiesPayloadSchema, msg, 'dataops:error', this.deps);
    if (!parsed) return;
    let found: LocalCopiesFound;
    // Every Organization Id the org was known by, as the Checkpoints page
    // lists its checkpoints by: what another org left under its alias is not its.
    const detector = this.deps.sandboxRefreshes;
    const refreshed = [
      detector?.organizationIdOf(parsed.orgId),
      ...(detector?.refreshesOf(parsed.orgId).map((one) => one.previousOrganizationId) ?? []),
    ].filter((id): id is string => id !== undefined);
    try {
      found = await readLocalCopies(
        orgNamesOf(parsed.orgId, this.deps.orgManager.getOrg(parsed.orgId), refreshed),
        {
          journalRoot: journalRootOf(),
          window: this.deps.configStore,
          windowFiles: this.held.records(),
        },
        parsed.before,
        parsed.holding,
      );
      const awaited = this.held.awaited(parsed.orgId);
      found.copies = found.copies.map((copy) =>
        copy.kind === 'backup' ? { ...copy, ...awaitedListed(awaited.get(copy.id)) } : copy,
      );
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'dataops:copies', 'dataops:error', msg, err);
      return;
    }
    for (const place of found.unread) {
      this.deps.log(`[WARN] dataops:copies: ${place.folder} not read (${place.reason})`);
    }
    const response = buildResponse(this.deps, msg, 'dataops:copies:response', { ...found });
    this.deps.broker.postToWebview(response);
    this.deps.log(`[TX] ${response.type} id=${response.id} count=${found.copies.length}`);
  }

  /**
   * Write one backup, records included, to a file the user picks, so it can
   * leave the machine.
   *
   * Nothing here touches the org: it reads what the backup kept and writes
   * it out {@link RESTORE_BATCH_SIZE} records at a time, as a restore reads
   * it. The document used to be built whole and posted to the page in one
   * message, which saved it as one file: every record of every object, up to
   * the cap of a million rows per object, held at once on both sides of the
   * bridge. The page now hears where the file went and the records written
   * per object, or that the dialog was dismissed.
   *
   * The document is the one the page saved (`sandforgeBackupVersion` 1):
   * the backup's id, org, time and record count, then each object's records
   * as an array, one record to a line.
   */
  private async export(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      dataOpsBackupExportPayloadSchema,
      msg,
      'dataops:error',
      this.deps,
    );
    if (!parsed) return;

    const metaKey = `backup:${parsed.operationId}`;
    const meta = this.deps.configStore.get<{
      orgId?: string;
      timestamp?: string;
      totalRecords?: number;
      objects?: Array<{ objectApiName: string; recordCount: number }>;
    }>(metaKey);

    if (!meta || meta.orgId !== parsed.orgId) {
      sendHandlerError(
        this.deps,
        'backup:export',
        'dataops:error',
        msg,
        new Error(`Backup not found: ${parsed.operationId}`),
        { code: 'BACKUP_NOT_FOUND' },
      );
      return;
    }

    const gone = await recordsGoneRefusal(this.deps.configStore, this.held.records(), {
      id: parsed.operationId,
      act: 'export',
      parts: (meta.objects ?? []).map((o) => ({ snapshotId: parsed.operationId, ...o })),
    });
    if (gone) {
      sendHandlerError(this.deps, msg.type, 'dataops:error', msg, gone, { code: gone.code });
      return;
    }

    const saved = await this.saveDialog.saveStream(
      `sandforge-backup-${parsed.operationId}.json`,
      (append) =>
        writeBackupDocument(parsed, meta, append, {
          first: async (object) =>
            (await this.rows.asFirstRead(parsed.operationId, object, RESTORE_BATCH_SIZE)) ?? [],
          since: (object) => this.rows.keptSince(parsed.operationId, object, RESTORE_BATCH_SIZE),
        }),
      ['json'],
    );
    answerBackupExport(this.deps, msg, parsed.operationId, saved);
  }

  /**
   * One object's records of a backup, {@link RESTORE_BATCH_SIZE} at a time,
   * wherever the backup keeps them: its file — one record to a line, or one
   * array for a backup taken before — or the config store, for a backup taken
   * before the files. Each pass over the answer reads them from the first.
   * Of a record a masking found changed since, the values it held last.
   */
  async batches(
    operationId: string,
    objectApiName: string,
  ): Promise<AsyncIterable<BackupRecord[]>> {
    const kept = await this.rows.latest(operationId, objectApiName, RESTORE_BATCH_SIZE);
    return kept ?? NO_RECORDS;
  }

  /**
   * Keep beside a snapshot's records what a masking found on some of them
   * since it was read, before it writes over them.
   *
   * @throws When they could not be: nothing would then give those values back.
   */
  async keepSince(
    operationId: string,
    objectApiName: string,
    lines: readonly SinceLine[],
  ): Promise<void> {
    const files = this.held.records();
    if (files) return files.keepSince(operationId, objectApiName, lines);
    const key = `backup:${operationId}:${sinceSideOf(objectApiName)}`;
    const before = this.deps.configStore.get<SinceLine[]>(key) ?? [];
    this.deps.configStore.set(key, [...before, ...lines], 'backups');
  }

  /** What {@link keepSince} kept of an object, a batch of lines at a time. */
  since(operationId: string, objectApiName: string): Promise<AsyncIterable<BackupRecord[]>> {
    return this.rows.since(operationId, objectApiName, RESTORE_BATCH_SIZE);
  }

  /** What a backup holds of a field, of the records {@link keepSince} kept another value of (`KeptRows.heldOf`). */
  heldOf(
    operationId: string,
    objectApiName: string,
    field: string,
  ): Promise<ReadonlyMap<string, readonly unknown[]>> {
    return this.rows.heldOf(operationId, objectApiName, field, RESTORE_BATCH_SIZE);
  }

  /** How many records of `parts` changed after they were read, as {@link keepSince} kept them, and were given back whole; none, undefined. */
  async changedSince(
    parts: ReadonlyArray<{ snapshotId: string; objectApiName: string }>,
    leftShort: LeftShort,
  ): Promise<ChangedSinceCount | undefined> {
    let count: ChangedSinceCount = { latest: 0 };
    for (const { snapshotId, objectApiName } of parts) {
      const kept = await this.rows.keptSince(snapshotId, objectApiName, RESTORE_BATCH_SIZE);
      count = countKept(kept, count, leftShort);
    }
    return count.latest > 0 || count.unsure ? count : undefined;
  }

  /**
   * The first record a restore of one object writes, read as the restore reads
   * them: merged by record for a Sync run's backup. None when it holds none.
   */
  async firstRecord(
    operationId: string,
    objectApiName: string,
    meta: Pick<BackupMeta, 'origin'>,
  ): Promise<BackupRecord | undefined> {
    const kept = await this.batches(operationId, objectApiName);
    const batches = meta.origin === 'sync' ? mergedById(kept, RESTORE_BATCH_SIZE).batches : kept;
    for await (const batch of batches) {
      if (batch[0] !== undefined) return batch[0];
    }
    return undefined;
  }

  /**
   * Enforce the `sandforge.backup.maxCount` retention policy for an org:
   * oldest backups (by meta timestamp) beyond the cap are deleted, including
   * their per-object record payloads. The org is the one the newest was taken
   * of: ten backups of another org, signed in under the same alias since,
   * deleted the way back of the one before. Those go by their age. One that a
   * masking which did not end reads to go on is left, as the retention by age
   * leaves it.
   */
  private async prune(orgId: string): Promise<void> {
    const maxCount = this.deps.services?.getSandforgeSetting?.('backup.maxCount', 10) ?? 10;
    const taken: Array<{ key: string; timestamp: string; organizationId?: string }> = [];
    for (const key of this.deps.configStore.getKeysByPrefix('backup:')) {
      // Meta keys are `backup:<operationId>`; record keys are
      // `backup:<operationId>:<objectApiName>` — skip the latter.
      const rest = key.slice('backup:'.length);
      if (rest.includes(':')) continue;
      const meta = this.deps.configStore.get<BackupMeta>(key);
      if (meta?.orgId !== orgId) continue;
      // What a Sync run wrote over is what its removal gives back: no number
      // of DataOps backups of the org pushes it out, only its age does.
      if (meta.origin === 'sync') continue;
      // A checkpoint's snapshot is no DataOps backup either, and its age is
      // the checkpoint's own.
      if (meta.origin === 'checkpoint') continue;
      // Nor is a slice: the snapshot of a set's eleventh slice took the way
      // back of its first. A set goes whole, with its age.
      if (meta.origin === 'slice') continue;
      taken.push({
        key,
        timestamp: meta.timestamp ?? '',
        organizationId: meta.organizationId,
      });
    }
    taken.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    const org = taken.at(-1)?.organizationId;
    const metas = taken.filter(
      ({ organizationId: of }) => of === undefined || org === undefined || sameAuditOrg(of, org),
    );
    if (metas.length <= maxCount) return;
    const leaves = this.leavesOnce();
    for (const { key, timestamp: takenAt } of metas.slice(0, metas.length - maxCount)) {
      if (leaves(orgId, { operationId: key.slice('backup:'.length), takenAt })) continue;
      await this.remove(key);
      this.deps.log(`[INFO] Pruned backup ${key} (retention: ${maxCount} per org)`);
    }
  }
}
