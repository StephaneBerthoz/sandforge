/**
 * What this machine keeps in clear of an org's records, store by store: the
 * inventory an erasure and a verified masking read before offering to delete
 * the copies taken before them, and `sandforge dataops copies` prints.
 *
 * The copies were kept in five places that knew nothing of each other: the
 * panel's backups, the command line's snapshots, the snapshots of an
 * environment's mask resource, the checkpoints, and the journals of their
 * rewinds. After an erasure the page said how many backups of the org the
 * machine kept, and read the panel's alone; a masking verified said nothing
 * of the snapshot that held the values it wrote over.
 *
 * Counts, dates, object names and folders: never a value, never a record Id.
 */

import type { MaskingWaiting } from './maskingWaiting.types.js';

/** Where a copy is kept, which says who deletes it. */
export type LocalCopyKind =
  /** A backup of the DataOps panel, in the editor's storage: the panel deletes it. */
  | 'backup'
  /** A snapshot of `sandforge dataops` or `sandforge backup`, in their store: `sandforge backup --delete`. */
  | 'snapshot'
  /** A snapshot of an environment's mask resource, beside its state: that environment's destroy deletes it. */
  | 'environment'
  /** A checkpoint, of the panel or `sandforge checkpoint` alike: either deletes it, with its rewinds' journals. */
  | 'checkpoint'
  /** The journal of a rewind, which holds the values the rewind wrote over: deleted with its checkpoint. */
  | 'rewind';

/** One copy of an org's records kept on this machine. */
export interface LocalCopy {
  kind: LocalCopyKind;
  /** A backup's, a set of slices', a checkpoint's or a rewind's id. */
  id: string;
  /** When its values were read from the org; absent when it does not say, a backup kept before dates were. */
  takenAt?: string;
  /** The records it holds; absent for a rewind's journal. */
  records?: number;
  /** The objects it holds, by API name. */
  objects: string[];
  /** What it was taken for: the snapshot of a masking, what a Sync run wrote over, a backup in slices. */
  origin?: 'masking' | 'sync' | 'slices';
  /** The Organization Id it was taken of, when it says. */
  organizationId?: string;
  /** The folder it is kept in; absent for a backup of the panel, kept in the editor's own storage. */
  folder?: string;
  /** Of an environment's snapshot: the environment and its mask resource. */
  environment?: { name: string; resource: string };
  /** Of a rewind's journal: the checkpoint it is kept in, and deleted with. */
  checkpointId?: string;
  /**
   * Of a snapshot, the objects whose records are no longer in its folder, by
   * API name: deleted by hand, or, of a backup of the panel, kept on another
   * host. Absent when every one is there, and when the folder was not read.
   */
  recordsGone?: string[];
  /** Of a set of slices, the slices whose records are no longer there, by number. */
  slicesGone?: number[];
  /** Set when none of its records is there: it holds no value here, and a restore puts back nothing. */
  nothingLeft?: true;
  /**
   * Set when what was looked for ({@link CopiesHolding}) may be in it, and why
   * that is not known: it could not be read through, or it holds what the
   * person was searched by on a record of another Id. Absent from a copy that
   * holds it, and when nothing was looked for.
   */
  doubt?: 'unread' | 'alike';
  /** Of a backup of the panel, the masking that did not end and reads it to go on: `BackupSummary.awaitedBy`. */
  awaitedBy?: MaskingWaiting;
}

/**
 * What the copies are asked for: the records an erasure wrote over or
 * deleted, or, no Id given, the objects a masking wrote over.
 */
export interface CopiesHolding {
  /** The objects whose records were written over or deleted. */
  objects: string[];
  /** Of an erasure, the Ids of those records. */
  ids?: string[];
  /** Of an erasure that deletes, the objects whose records the org deleted along with them. */
  along?: string[];
  /** What the person was searched by: compared with what a copy holds, and kept nowhere. */
  email?: string;
  name?: string;
  phone?: string;
}

/** A place of this machine that could not be read: its copies are not counted. */
export interface LocalCopiesUnread {
  folder: string;
  reason: string;
}

/** What this machine keeps of one org, newest first. */
export interface LocalCopiesFound {
  /** The Organization Ids the copies listed were taken of. */
  organizationIds: string[];
  /** Set when only the copies taken up to this instant were asked for: those that hold the values of before. */
  before?: string;
  copies: LocalCopy[];
  /** Set when a copy had to hold something ({@link CopiesHolding}): the org's others, which do not and are not listed. */
  without?: number;
  unread: LocalCopiesUnread[];
}
