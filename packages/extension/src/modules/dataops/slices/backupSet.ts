/**
 * The manifest of a set of slices: a masking run, or a backup, that cuts each
 * object into slices of as many rows as a snapshot holds, consecutive by Id,
 * each slice backed up whole — and, for a masking run, masked from its
 * snapshot just after.
 *
 * One snapshot of every row a run masks held up to a million rows of an
 * object, and a run past it was refused, its only way out to mask without
 * keeping the values. A slice is a snapshot of its own, so a set holds as
 * many rows as its slices do, and each slice is restored, and resumed, on
 * its own.
 *
 * Kept in the config store under `backupSet:<setId>`, beside the snapshots'
 * own metadata (`backup:<snapshotId>`), read back through its schema: an
 * entry edited by hand or written by another version is no set, and nothing
 * is resumed or restored from it.
 */

import * as z from 'zod';
import type {
  BackupSetSummary,
  SliceSetOpen,
  SliceSetResult,
  SliceSetState,
  SliceSummary,
} from '@sandforge/shared';

import type { ConfigStore } from '../../../core/storage/ConfigStore.js';
import { readKept } from '../../../core/storage/unreadKept.js';
import { notedObjects } from '../backupNotes.js';
import type { SliceStop } from './requestRoom.js';
import { shortOfSet } from './setReach.js';
import { slicesReachedOf, type SlicesReached } from './slicesReached.js';

/** Key prefix of a set's manifest in the config store. */
export const BACKUP_SET_PREFIX = 'backupSet:';

/** Config store category of the manifests. */
const BACKUP_SET_CATEGORY = 'backups';

/** A record id, 15 or 18 letters and digits: what goes into a statement as it is. */
const RECORD_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** What the Ids of an object's records begin with. */
export const KEY_PREFIX = z.string().regex(/^[A-Za-z0-9]{3}$/);

/** A date as `toISOString` writes it. */
const ISO_DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/);

const countSchema = z.number().int().nonnegative();

/** One slice of an object. */
const sliceSchema = z.object({
  /** Its number in the set, from 1, whatever its object: `--slice 2` names one slice. */
  index: z.number().int().positive(),
  /** The last row of the slice before it: the slice holds the rows past it. Absent for the first. */
  afterId: z.string().regex(RECORD_ID).optional(),
  /**
   * The last row its snapshot holds, once taken: the next slice starts past
   * it. For a slice of late rows, the end of the range it was taken in.
   */
  lastId: z.string().regex(RECORD_ID).optional(),
  /** Rows its snapshot holds. */
  rows: countSchema,
  /** The snapshot it is backed up in: `<setId>-s0001`. */
  snapshotId: z.string().min(1).max(240),
  /** When its snapshot was taken, on this machine's clock. */
  takenAt: ISO_DATE.optional(),
  /**
   * The org's clock just before its snapshot was read: a row created in its
   * range since is one no slice holds (`late`).
   */
  readSince: ISO_DATE.optional(),
  state: z.enum(['pending', 'snapshotted', 'masking', 'masked', 'restored']),
  masked: countSchema,
  /** Of those, the rows that keep a value in a field the org takes no other in (`keptValues.ts`). */
  keepAValue: countSchema.optional(),
  /** Rows on its list (`refusedRows.ts`): those the org refused, and those put back since. */
  refused: countSchema,
  /**
   * Of those, the rows a restore or a rewind put back once the slice had
   * masked them, for the resume of the set to mask again.
   */
  putBack: countSchema.optional(),
  /** Rows of its snapshot the org no longer had when the run wrote them. */
  deletedSince: countSchema,
  nothingToMask: countSchema,
  /** Rows of the update it stopped on, whose answer never came back. */
  unanswered: countSchema.optional(),
  /** Set on a slice of rows created during the run in a range a slice before masked. */
  late: z.literal(true).optional(),
  /** Rows the slice was read with: fewer than the set's size when the org would not read that many. */
  sizeUsed: z.number().int().positive(),
  /** Rows created in its range since its snapshot, which no slice holds yet. */
  lateLeft: countSchema.optional(),
  /** Of a slice of late rows, the slice whose range it was read in. */
  lateOf: z.number().int().positive().optional(),
  /**
   * Of a slice whose late rows filled a slice of their own: the last of
   * them read, which the next slice of late rows of its range starts past.
   */
  lateAfterId: z.string().regex(RECORD_ID).optional(),
  /** When a restore last wrote it back. */
  restoredAt: ISO_DATE.optional(),
  /**
   * When one last wrote it back but for some values, and the fields that held
   * them: the org refused them, or the user may not write the field, and its
   * records hold another value or were not compared. A restore of the set takes
   * it up again.
   */
  restoredBut: z.object({ at: ISO_DATE, fields: z.array(z.string().max(255)) }).optional(),
});

/** One object of a set. */
const objectSchema = z.object({
  objectApiName: z.string().min(1).max(255),
  /** What the Ids of its records begin with, of an object the run found empty: no slice says it. */
  keyPrefix: KEY_PREFIX.optional(),
  /** The filter the run held its rows to. */
  where: z.string().max(2000).optional(),
  /** The fields the snapshots read, all of them when absent. */
  select: z.string().max(100_000).optional(),
  /**
   * Of a masking, each field it writes with its method and its settings, the
   * salt of a hash left out: its verification names them, whatever became of
   * the template since. Absent from a set kept before it was.
   */
  rules: z
    .array(
      z.object({
        fieldApiName: z.string().min(1).max(255),
        method: z.string().max(40).optional(),
        config: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .optional(),
  /** Whether every row of it, up to the last by Id, is in a slice. */
  done: z.boolean(),
  /** Rows past the last slice's end created while the run went on, said at its end. */
  tailLeft: countSchema.optional(),
  /**
   * Rows it held, in slices or not, as the last run of the set counted it
   * (`setReach.ts`). Absent when the org gave only an approximate figure, and
   * from a set kept before 1.95.0.
   */
  counted: countSchema.optional(),
  /**
   * Set once what was created during the set's runs, behind its slices and
   * past the last, was counted. Absent when a stop or a refusal of the org
   * came first, and from a set kept before 1.95.0.
   */
  lateCounted: z.literal(true).optional(),
  /**
   * The most times the rows of one update still refused went again, their
   * phones or their emails written another way: what a resume that tries them
   * again sends beside. Absent when none did, and from a set kept before.
   */
  sentAgain: countSchema.optional(),
  /**
   * The reads of the org's validation rules that the rows still refused take,
   * tried again: once a run, however many updates try them. Absent when their
   * refusals had no rule read, and from a set kept before.
   */
  rulesRead: countSchema.optional(),
  /** Of a backup, the fields its slices did not keep, or a restore leaves: see `BackupObjectNotes`. */
  notKept: z.array(z.string().max(255)).optional(),
  encryptedUnread: z.string().optional(),
  fileContents: z.array(z.string().max(255)).optional(),
  notWritable: z.array(z.string().max(255)).optional(),
  /** Of a backup, the archived tasks or events among its slices' rows. */
  archived: countSchema.optional(),
  slices: z.array(sliceSchema),
});

const setSchema = z.object({
  setId: z.string().min(1).max(200),
  kind: z.enum(['masking', 'backup']),
  orgId: z.string().min(1).max(200),
  /** Which org the rows were read from (`Organization.Id`): a restore into another is asked about. */
  organizationId: z.string().max(18).optional(),
  templateId: z.string().min(1).max(200).optional(),
  /** `maskingFingerprint` of the run, its slices' size among it. */
  fingerprint: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  /** Rows a slice holds at most. */
  size: z.number().int().positive(),
  state: z.enum(['open', 'done', 'abandoned']),
  startedAt: ISO_DATE,
  /** The org's clock as the set began: what a row created since is told by. */
  serverStartedAt: ISO_DATE.optional(),
  lastActivityAt: ISO_DATE,
  /** Requests the set's runs sent, all of them. */
  requestsSpent: countSchema,
  /**
   * A digest of the key its slices were masked with, never the key: a resume
   * masking with another one would give the same address another digest.
   */
  keyCheck: z
    .string()
    .regex(/^[0-9a-f]{16}$/)
    .optional(),
  /**
   * Whether the user a backup in slices read the org as held View All Data
   * (`readAs.ts`), read once for the set: without it, its slices hold what
   * that user saw. Absent from a masking set, and from a set kept before.
   */
  readAs: z
    .union([z.object({ viewAllData: z.boolean() }), z.object({ unread: z.string().max(4000) })])
    .optional(),
  /**
   * Of a masking with the automatic template that a resume carried on, the
   * fields personal in the org since it began, which it left as they were, and
   * whether it could not tell them all (`recognizedSince.ts`).
   */
  recognizedSince: z.array(z.string().max(255)).optional(),
  recognizedSinceUnread: z.literal(true).optional(),
  /** Of a masking, the records someone changed as it wrote (`changedAsMasked.ts`): a restore leaves them. */
  changedAsItWrote: z.array(z.string().max(18)).optional(),
  objects: z.array(objectSchema),
});

/** One slice of a set, as its manifest keeps it. */
export type BackupSlice = z.infer<typeof sliceSchema>;

/** One object of a set. */
export type BackupSetObject = z.infer<typeof objectSchema>;

/** A set of slices, as its manifest keeps it. */
export type BackupSet = z.infer<typeof setSchema>;

/**
 * The id of a slice's snapshot: the set's, and the slice's number on four
 * digits. No colon, which the keys of a backup's records add after its id.
 */
export function sliceSnapshotId(setId: string, index: number): string {
  return `${setId}-s${String(index).padStart(4, '0')}`;
}

/** Every slice of a set, in their order. */
export function slicesOf(set: Pick<BackupSet, 'objects'>): BackupSlice[] {
  return set.objects.flatMap((o) => o.slices).sort((a, b) => a.index - b.index);
}

/** The number the next slice of a set takes. */
export function nextSliceIndex(set: Pick<BackupSet, 'objects'>): number {
  return slicesOf(set).reduce((most, slice) => Math.max(most, slice.index), 0) + 1;
}

/** Whether a slice is done with: masked, or, of a backup, backed up. */
export function sliceDone(slice: Pick<BackupSlice, 'state'>): boolean {
  return slice.state === 'masked' || slice.state === 'snapshotted' || slice.state === 'restored';
}

/** Rows of a set its slices hold. */
export function setRows(set: Pick<BackupSet, 'objects'>): number {
  return slicesOf(set).reduce((sum, slice) => sum + slice.rows, 0);
}

/**
 * One slice as a result, a listing and a restore say it: the rows it was read
 * with too, when the org would not read as many as its set's slices hold.
 */
export function sliceSummaryOf(
  objectApiName: string,
  slice: BackupSlice,
  size: number,
): SliceSummary {
  return {
    index: slice.index,
    objectApiName,
    snapshotId: slice.snapshotId,
    rows: slice.rows,
    masked: slice.masked,
    // Rows put back since a slice masked them come off that count alone.
    ...(slice.keepAValue && slice.masked > 0
      ? { keepAValue: Math.min(slice.keepAValue, slice.masked) }
      : {}),
    refused: Math.max(0, slice.refused - (slice.putBack ?? 0)),
    ...(slice.putBack ? { putBack: slice.putBack } : {}),
    deletedSince: slice.deletedSince,
    nothingToMask: slice.nothingToMask,
    state: slice.state,
    ...(slice.late ? { late: true as const } : {}),
    ...(slice.sizeUsed < size ? { sizeUsed: slice.sizeUsed } : {}),
    ...(slice.restoredAt ? { restoredAt: slice.restoredAt } : {}),
    ...(slice.restoredBut ? { restoredBut: slice.restoredBut } : {}),
  };
}

/** Whether a restore put back all it could of a slice, the values of `restoredBut` aside. */
export function isPutBack(slice: Pick<BackupSlice, 'restoredAt' | 'restoredBut'>): boolean {
  return slice.restoredAt !== undefined || slice.restoredBut !== undefined;
}

/** Note a slice as put back now, whole or but for a value of each of the fields `without`. */
export function notePutBack(
  set: BackupSet,
  slice: BackupSlice,
  without: ReadonlySet<string>,
): void {
  const at = new Date().toISOString();
  set.lastActivityAt = at;
  slice.state = 'restored';
  delete slice.restoredAt;
  delete slice.restoredBut;
  if (without.size === 0) slice.restoredAt = at;
  else slice.restoredBut = { at, fields: [...without].sort() };
}

/** Rows created during the run that no slice holds yet: past the last slice, and in ranges masked. */
export function lateRowsOf(set: Pick<BackupSet, 'objects'>): number {
  return set.objects.reduce(
    (sum, o) => sum + (o.tailLeft ?? 0) + o.slices.reduce((rows, s) => rows + (s.lateLeft ?? 0), 0),
    0,
  );
}

/**
 * Whether a set masked every row of its objects, what was created while its
 * runs went included: read to the end, none refused, and what came counted,
 * for a count the org refused said nothing of it.
 */
export function maskedWhole(set: Pick<BackupSet, 'objects'>): boolean {
  return (
    lateRowsOf(set) === 0 &&
    set.objects.every(
      (o) =>
        o.done && o.lateCounted === true && o.slices.every((s) => sliceDone(s) && s.refused === 0),
    )
  );
}

/**
 * A set as a run's end says it.
 *
 * @param run.stopped - Why the run stopped before its last slice, when it did.
 */
export function sliceSetResultOf(
  set: BackupSet,
  run: { requestsSpent: number; stopped?: SliceStop },
): SliceSetResult {
  const { lateNotCounted } = shortOfSet(set);
  const { code, params, message, budget, lastCheck } = run.stopped ?? {};
  return {
    setId: set.setId,
    size: set.size,
    state: set.state,
    objects: set.objects.map((o) => ({
      objectApiName: o.objectApiName,
      slices: o.slices.map((slice) => sliceSummaryOf(o.objectApiName, slice, set.size)),
    })),
    lateRecords: lateRowsOf(set),
    requestsSpent: run.requestsSpent,
    ...(budget !== undefined ? { stoppedOnBudget: true as const } : {}),
    ...(lastCheck !== undefined ? { lastCheckLeft: { requests: lastCheck } } : {}),
    ...(code !== undefined && message !== undefined
      ? { stoppedFor: { code, message, ...(params ? { params } : {}) } }
      : {}),
    slicesLeft:
      lastCheck === undefined &&
      set.objects.some((o) => !o.done || o.slices.some((s) => !sliceDone(s))),
    ...(lateNotCounted ? { lateNotCounted } : {}),
  };
}

/**
 * Where a set stands as a listing gives it: a backup in slices that is not
 * done is `partial` — no run takes a backup up, so it is never open to
 * resume, whether it stopped, was cancelled, or its window closed under it.
 * Listed `open`, a backup stopped part way read as one a run would finish,
 * against what the help and the backup's own notice said of it. A masking
 * set as it is kept: an open one is resumed.
 */
export function listedSetStateOf(set: Pick<BackupSet, 'kind' | 'state'>): SliceSetState {
  return set.kind === 'backup' && set.state === 'open' ? 'partial' : set.state;
}

/** A set as the backup listing gives it. */
export function backupSetSummaryOf(set: BackupSet): BackupSetSummary {
  const wheres = Object.fromEntries(
    set.objects.flatMap((o) => (o.where ? [[o.objectApiName, o.where] as const] : [])),
  );
  const notes = notedObjects(set.objects);
  return {
    setId: set.setId,
    orgId: set.orgId,
    kind: set.kind,
    state: listedSetStateOf(set),
    startedAt: set.startedAt,
    lastActivityAt: set.lastActivityAt,
    size: set.size,
    totalRecords: setRows(set),
    ...(set.templateId ? { templateId: set.templateId } : {}),
    slices: set.objects.flatMap((o) =>
      o.slices.map((s) => sliceSummaryOf(o.objectApiName, s, set.size)),
    ),
    ...(Object.keys(wheres).length > 0 ? { wheres } : {}),
    ...(notes.length > 0 ? { notes } : {}),
    ...(set.readAs ? { readAs: set.readAs } : {}),
    ...(set.changedAsItWrote?.length ? { changedAsItWrote: set.changedAsItWrote.length } : {}),
  };
}

/** A set open on an org, as a coverage names it. */
export function sliceSetOpenOf(set: BackupSet): SliceSetOpen {
  return {
    setId: set.setId,
    savedAt: set.lastActivityAt,
    ...setReached(set),
    state: set.state,
    size: set.size,
  };
}

/** How far a masking set went, in slices and in records. */
export function setReached(set: BackupSet): SlicesReached {
  return slicesReachedOf(
    set.objects.flatMap((o) => o.slices.map((s) => sliceSummaryOf(o.objectApiName, s, set.size))),
  );
}

/**
 * The manifests of the sets of slices, in the config store: `snapshots.json`
 * on a command line, the window's state in the editor.
 */
export class BackupSetStore {
  /** @param configStore - The configuration store backend. */
  constructor(private readonly configStore: ConfigStore) {}

  /** A set's manifest, or undefined when none reads as one. */
  get(setId: string): BackupSet | undefined {
    const set = readKept(
      setSchema,
      this.configStore.get(this.key(setId)),
      `The set of slices ${setId}`,
    );
    return set?.setId === setId ? set : undefined;
  }

  /**
   * Keep a set's manifest, in place of the one kept before.
   *
   * @throws When it does not read as a set: a manifest kept is one read back.
   */
  save(set: BackupSet): void {
    this.configStore.set(this.key(set.setId), setSchema.parse(set), BACKUP_SET_CATEGORY);
  }

  /** Forget a set's manifest. */
  delete(setId: string): void {
    this.configStore.delete(this.key(setId));
  }

  /** Every set kept, of one org when one is named. */
  list(orgId?: string): BackupSet[] {
    return this.configStore
      .getKeysByPrefix(BACKUP_SET_PREFIX)
      .map((key) => this.get(key.slice(BACKUP_SET_PREFIX.length)))
      .filter((set): set is BackupSet => set !== undefined)
      .filter((set) => orgId === undefined || set.orgId === orgId);
  }

  /** The masking set of a template left open, if one is: on an org, or on any when none is named. */
  openFor(orgId: string | undefined, templateId: string): BackupSet | undefined {
    return this.list(orgId).find(
      (set) => set.kind === 'masking' && set.state === 'open' && set.templateId === templateId,
    );
  }

  /** The set a slice's snapshot belongs to, if one does. */
  ofSnapshot(snapshotId: string): BackupSet | undefined {
    return this.list().find((set) => slicesOf(set).some((s) => s.snapshotId === snapshotId));
  }

  private key(setId: string): string {
    return `${BACKUP_SET_PREFIX}${setId}`;
  }
}
