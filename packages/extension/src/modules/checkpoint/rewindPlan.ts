/**
 * What one pass of a rewind sets out to do, record by record, made from two
 * diffs since the checkpoint and nothing else: the one the user confirmed —
 * or, for the second pass, the plan of the first — and the one read as the
 * pass begins. Nothing is read from the org: each diff's classes and spooled
 * reads are in its folder (`rewindDiff`), and the plan is written to a folder
 * of its own as it is made, so no plan of a large org is held whole.
 *
 * **Confirmed and still to do.** A record is acted on when the user confirmed
 * it, in a class, and the fresh diff finds it in that class still: a record
 * that no longer differs is skipped, and one that differs since the preview
 * is left, named, for another rewind to take — a busy org never keeps a
 * rewind going, and a rewind never does more than its user confirmed. A
 * record confirmed as one that comes back with its parent, to be deleted
 * again, is deleted once the fresh diff finds it back, and so is a carrier —
 * a record the checkpoint does not hold, brought back for a moment with the
 * records of it that its delete took along; one confirmed to be brought back,
 * and given its values once back, is given them when someone brought it back
 * since.
 *
 * **The second pass** acts on what is left of the first one's plan, and on
 * what the rewind's own users — the one it writes as, the org's Automated
 * Process — created or changed after Tr: what its automation did in answer.
 * Not on what those users created or changed before its first write, which
 * its writes did not set off (`changedBefore`): it is left, whoever made it.
 * What anyone else changed after Tr is left as they made it, and named. A
 * record whose last change after Tr is no later than what an earlier removal
 * of the rewind left on it (`removalStamps`) is the rewind's own doing,
 * whoever the org names its last modifier: an undelete moves the dates of
 * what it brings back.
 *
 * **What is deleted** is handed to the removal (`removeRunRecords`) spooled,
 * with its options: `runStartedAt` T1, the checkpoint's end, exact — a record
 * created before it that hangs from a record to delete existed at the
 * checkpoint or was read with it, and keeps its parent; `runEndedAt` one
 * second before Tr, and `includeChanged` false — the org dates a write to its
 * second, so a record dated in Tr's second may have changed after the rewind
 * began, and the give-back holds a record to the same rule. Out of it:
 *
 * - a record whose parent this pass deletes too, and which the removal takes
 *   along with it — created at or after T1, unchanged since Tr: it goes with
 *   its parent, and Undo brings it back with it. Sent on its own it would be
 *   deleted alone, children going first, and a record deleted alone whose
 *   parent is deleted after it stays in the recycle bin for good: its
 *   undelete answers that it is not there, with its parent, after it or
 *   before it (a case under an account, live). Of an object Salesforce
 *   undeletes only with its parent (an opportunity's products), one whose
 *   parent stays is deleted alone, and Undo couldn't bring it back: it is
 *   sent only once that was accepted, and left otherwise. So is one, of any
 *   object, sent alone before a record it points at that this pass deletes
 *   too: one the removal would not take along with its parent — made while
 *   the checkpoint was taken, brought back since — and one whose lookup
 *   restricts that record's delete, which the org refuses while it lives (a
 *   case's account, live; an entitlement's, whatever the describe says,
 *   `withRefusedParents`). Each such record is said beside that record
 *   (`beforeParent`), for the journal;
 * - the relation, to another account, of a contact that goes along with its
 *   own, which the org refuses while the relation is there, or of any contact
 *   this pass deletes when it deletes that account too, which no undelete
 *   brings back: sent on its own first, as a record sent before one it points
 *   at is (`rewindRelations.ts`). So of a relation the checkpoint does not
 *   hold, which the fresh diff read (`relationsOutside.ts`): the one record of
 *   an object outside the checkpoint this module sends;
 * - a contact's relation to its own account, the direct one, whose contact
 *   made since this pass leaves: Salesforce deletes it only with the contact
 *   (`contactKept`); and one changed after Tr whose contact this pass
 *   deletes, which no longer goes with it: kept, as changed while the rewind
 *   ran, and its contact with it;
 * - in a checkpoint of picked objects, a record that records outside the
 *   checkpoint created since hang from, unless their deletion was accepted:
 *   the removal would take them along;
 * - a record that holds one left — left for any of these reasons, or for
 *   being new since the preview — through a field whose parent's delete takes
 *   it along: deleting it would take the record left along with it. Kept, for
 *   as far up as such records hang.
 *
 * **What is given back** — the records changed since, and the records brought
 * back, which come back with the values they had when deleted — is given back
 * before the deletions, so that a record moved under a parent created since
 * goes back to its own first. But a record that a record deleted by this pass
 * names through such a field holds values its child holds in place: seen
 * live, an opportunity's price book cannot change while it has products, and
 * its amount is theirs to add up. Given back first, those fields were refused.
 * Such a record is given back after the deletions; one that is itself the
 * child of a record this pass deletes is given back before them as well, and
 * again after. One whose children come back with it, to be deleted by the
 * second pass, is given back by the second pass, after them.
 *
 * **What is brought back** goes parents first: the checkpoint's reading order
 * is children first, and the undelete follows the order it is given.
 *
 * **A row of a custom setting** is brought back, and given its values, only
 * once no live row holds its key: a hierarchy's owner — the org, a profile, a
 * user — or a list's name. Salesforce refuses the undelete of a hierarchy's
 * row whose owner another row holds (`DUPLICATE_VALUE`), but takes a list's
 * row back over another of the same name, and the list then holds two rows
 * of one name (P-C2), of which Apex reads one. So a row whose key a live row
 * made, changed or brought back since holds — read from the fresh diff, as
 * the row came to the bin and as that row is now — waits: this pass deletes
 * that row, or gives it its own key back, and the second brings the row
 * back, the key free; the rewind deletes the duplicate first rather than
 * give the live row the checkpoint's values, so the row keeps its Id and a
 * fresh preview finds nothing to rewind. A row still waiting after the
 * second pass is left in the bin, named (`keyTaken`), the row holding its
 * key left as someone made it. A row made again is not held back: the org
 * refuses an insert of a key taken, for both kinds (`DUPLICATE_VALUE`, and
 * `FIELD_INTEGRITY_EXCEPTION` for a list), and the second pass makes it.
 *
 * **What is made again** — records the recycle bin no longer gives back,
 * which come back with new Ids — goes parents first too, once what is brought
 * back is back: a record made again names its parent by the Id the parent has
 * then. It is made only once that its Ids are new was accepted, and left
 * otherwise (`recreateNotAccepted`).
 *
 * **The links between files and records**, of a checkpoint that holds files,
 * are told apart by the diffs (`fileLinksDiff`), each by its file and its
 * record — a link inserted again has a new Id — and planned as records are:
 * one confirmed that the fresh diff finds in the same class is acted on, one
 * it finds otherwise is left (`changedSincePreview`). A link added since is
 * removed, one of the checkpoint removed since inserted again, one whose
 * sharing changed given it back; never one whose file or record this pass
 * deletes, which goes with it. The second pass inserts again too a link the
 * first expected back with a file or a record it brought back or made again,
 * which the org did not bring back with it. A file a checkpoint of picked
 * objects keeps for what it is shared with outside it has its links to the
 * records it holds removed (`unlinkFrom`), the file left where it is. A
 * checkpoint taken before files were held has no link to plan.
 *
 * **A rewind of some objects** (`objects`) reads the same two diffs, of every
 * object, and acts on the objects picked alone, plus what rewinding them
 * brings about: the children of an object not picked created since that come
 * back with a parent it brings back go again, as leaving them would make a
 * state that never existed; and those created since under a record it
 * deletes go with it, once that was accepted, named beside it as what goes
 * along of the objects picked is (`along`), and counted. It never does more
 * than confirmed, so it never extends itself to what the records picked
 * depend on: it leaves them, and names the object to add (`needs`).
 *
 * - A record to bring back that comes back only with a parent the rewind
 *   leaves in the bin — the parent's object not picked, or that parent left
 *   itself — is left (`needsUnpickedParent`); so is one to make again whose
 *   parent, through a field whose parent's delete takes it along, the rewind
 *   leaves deleted. A carrier of an object not picked is not brought back.
 * - A lookup of a record given back or made again that names a record the
 *   rewind leaves deleted is left, the record's other fields written: the org
 *   refuses a lookup to a record in the recycle bin (`ENTITY_IS_DELETED`,
 *   P-D4). The snapshot's values are read for it (`heldRows`).
 * - A record to delete under which records of an object not picked hang,
 *   created since, is kept unless deleting what hangs from it outside what the
 *   rewind rewinds was accepted (`outsideNotAccepted`); one under which records
 *   of such an object that stay hang — changed since, moved under it — is kept
 *   (`holdsLeft`): the removal would keep it for them all the same.
 * - A record given back under which records of an object not picked hang,
 *   created since, has the values they hold in place refused by the org (an
 *   opportunity's price book under its products): named (`heldByUnpicked`),
 *   given back for the rest.
 *
 * A lookup of a record not picked that names a record the rewind deletes,
 * through a field whose parent's delete does not take it along, is emptied by
 * the org, the record dated that second (P-D4): said, never written. Of the
 * links between files and records, a rewind that leaves files out writes none.
 */

import { randomBytes } from 'node:crypto';
import { appendFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  sanitizeSoqlObjectName,
  type CheckpointObject,
  type CheckpointTakenBy,
  type ForgeRemovalSpan,
  type OrgCheckpoint,
  type RewindDiff,
  type RewindSelectionAct,
  type RewindSelectionLeftReason,
  type RewindSelectionPlan,
  type RewindUndoCannot,
} from '@sandforge/shared';
import { EMAIL_RELATION } from '../../core/common/emailRelations.js';
import {
  ACCOUNT_CONTACT_RELATION,
  CONTACT,
  EMAIL_MESSAGE,
  TASK,
} from '../../core/common/platformRecords.js';
import { setBackToDraftOf, type RunRemovalOptions } from '../forge/ForgeRunRemoval.js';
import { orgDateTime } from '../sync/SyncDelta.js';
import type { SyncRestoreInput } from '../sync/SyncRunRestore.js';
import type { ChangedBefore } from './changedBeforeWriting.js';
import { withRefusedParents } from './checkpointFields.js';
import { OrgReadStopped, type OrgRow } from './compositeQueries.js';
import {
  fileLinkChangedLineSchema,
  fileLinkClassFileOf,
  fileLinkLineSchema,
  type FileLinkClass,
} from './checkpointFiles.js';
import { FILE_LINK_OBJECT, FILE_OBJECT, customSettingKeyOf } from './checkpointScope.js';
import { emailsBeforeTheirTasks } from './broughtBackAlong.js';
import { emailOfEachTask } from './emailTaskTogether.js';
import {
  CHECKPOINT_FILE_MODE,
  makePrivateDir,
  type CheckpointFolder,
} from './OrgCheckpointStore.js';
import { deletedSpoolOf, liveSpoolOf, spooledRows } from './orgStreams.js';
import { outsideGoing } from './outsideWent.js';
import { outsideRelationsIn } from './relationsOutside.js';
import { classFileOf } from './rewindDiff.js';
import { relationSentFirst, type ContactRelation } from './rewindRelations.js';
import { SNAPSHOT_CHUNK_IDS, SnapshotIndex, type Recreated } from './snapshotIndex.js';
import {
  IdSpoolWriter,
  RecordKeySet,
  SpooledRunRecords,
  type IdSpool,
} from './spooledRunRecords.js';

/** The grain the org dates a write to: its second, truncated. */
const ORG_DATE_GRAIN_MS = 1_000;

/** Ids a plan names of the records it left for one reason, beside how many there are. */
const LEFT_IDS_NAMED = 25;

/** Lines a plan's class file is written by at a time. */
const LINES_PER_WRITE = 2_000;

/** A Salesforce id, of either length. */
const RECORD_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** The classes of a diff a rewind acts on. */
type ActedClass =
  | 'createdSince'
  | 'broughtBackSince'
  | 'comesBackWithParent'
  | 'giveBack'
  | 'inBin'
  | 'withParent'
  | 'deletedWhileTaken'
  | 'toRecreate'
  | 'carrier';

const ACTED: readonly ActedClass[] = [
  'createdSince',
  'broughtBackSince',
  'comesBackWithParent',
  'giveBack',
  'inBin',
  'withParent',
  'deletedWhileTaken',
  'toRecreate',
  'carrier',
];

/** A class as a flag of the records confirmed in it. */
const CLASS_FLAG: Readonly<Record<ActedClass, number>> = {
  createdSince: 1,
  broughtBackSince: 2,
  comesBackWithParent: 4,
  giveBack: 8,
  inBin: 16,
  withParent: 32,
  deletedWhileTaken: 64,
  toRecreate: 128,
  carrier: 256,
};

/** Set on a record confirmed once the fresh diff found it where it was confirmed. */
const STILL_TO_DO = 1 << 15;

/**
 * For each class of the fresh diff, the classes a record was confirmed in
 * that it is acted on from. One confirmed to come back with its parent and go
 * again, found back, is a record created since: it goes. So is a carrier
 * found back, brought back for a moment by the first pass, or by a rewind
 * stopped before its second: created since, or in the recycle bin at the
 * checkpoint and brought back since. One confirmed to be brought back, which
 * comes back with the values it had when deleted and is given its checkpoint
 * values then, found back already — by the first pass, or by a rewind stopped
 * before it gave them — is given them all the same. One someone brought back
 * since the preview is left (`changedBeforeWriting.ts`).
 */
const CONFIRMED_AS: Readonly<Record<ActedClass, number>> = {
  createdSince: CLASS_FLAG.createdSince | CLASS_FLAG.comesBackWithParent | CLASS_FLAG.carrier,
  broughtBackSince: CLASS_FLAG.broughtBackSince | CLASS_FLAG.carrier,
  comesBackWithParent: CLASS_FLAG.comesBackWithParent,
  giveBack: CLASS_FLAG.giveBack | CLASS_FLAG.inBin | CLASS_FLAG.withParent,
  inBin: CLASS_FLAG.inBin,
  withParent: CLASS_FLAG.withParent,
  deletedWhileTaken: CLASS_FLAG.deletedWhileTaken,
  toRecreate: CLASS_FLAG.toRecreate,
  carrier: CLASS_FLAG.carrier,
};

/** The classes a pass deletes. */
const DELETED: ReadonlySet<ActedClass> = new Set(['createdSince', 'broughtBackSince']);

/**
 * Why a plan leaves a record that differs as it is:
 *
 * - `changedSincePreview`: the fresh diff finds it where the user did not
 *   confirm it — new since the preview, or for the second pass not in the
 *   first one's plan —, or it was changed after the read the rewind acts on
 *   and before its first write: another rewind takes it;
 * - `changedDuringRewind`: another user changed it after Tr: left as they
 *   made it;
 * - `outsideNotAccepted`: records outside the checkpoint created since hang
 *   from it, and their deletion was not accepted;
 * - `holdsLeft`: a record left hangs from it, which its deletion would take
 *   along, or for which Salesforce refuses its deletion;
 * - `noUndoNotAccepted`: it would be deleted on its own in an object
 *   Salesforce undeletes only with its parent, and that Undo couldn't bring it
 *   back was not accepted;
 * - `beforeParentNotAccepted`: it would be deleted on its own before a record
 *   it points at that the pass deletes next, which leaves it in the recycle
 *   bin for good, and that Undo couldn't bring it back was not accepted;
 * - `recreateNotAccepted`: the recycle bin no longer gives it back, it would
 *   be made again with a new Id, and that its Id is new was not accepted;
 * - `contactKept`: a contact's relation to its own account, the direct one,
 *   whose contact stays: Salesforce deletes it only with the contact;
 * - `keyTaken`: a row of a custom setting to bring back, whose owner or name
 *   a live row made, changed or brought back since holds: brought back by the
 *   next pass, once that row is gone, and left in the bin by the last;
 *
 * and, of a rewind limited to some objects, of the records of those picked:
 *
 * - `needsUnpickedParent`: it comes back only with a parent the rewind leaves
 *   in the bin, or is made again under one; or a lookup of it names a record
 *   the rewind leaves deleted, and that lookup alone is left;
 * - `heldByUnpicked`: records of an object not picked created since hang from
 *   it and hold some of its values in place, which the org refuses to give
 *   back while they are there; it is given back for the rest;
 * - `outsideNotAccepted` and `holdsLeft` as above, the records that hang from
 *   it being of an object not picked; `contactKept` as above, its contact
 *   being of an object not picked.
 */
export type RewindPlanLeftReason =
  | 'changedSincePreview'
  | 'changedDuringRewind'
  | 'outsideNotAccepted'
  | 'holdsLeft'
  | 'noUndoNotAccepted'
  | 'beforeParentNotAccepted'
  | 'recreateNotAccepted'
  | 'contactKept'
  | 'keyTaken'
  | 'needsUnpickedParent'
  | 'heldByUnpicked';

/** The reasons, each as a flag of the records left for it. */
const LEFT_FLAG: Readonly<Record<RewindPlanLeftReason, number>> = {
  changedSincePreview: 1,
  changedDuringRewind: 2,
  outsideNotAccepted: 4,
  holdsLeft: 8,
  noUndoNotAccepted: 16,
  beforeParentNotAccepted: 32,
  recreateNotAccepted: 64,
  keyTaken: 128,
  needsUnpickedParent: 256,
  heldByUnpicked: 512,
  contactKept: 1024,
};

/** Beside {@link LEFT_FLAG}, a record an earlier removal of the rewind had to leave (`stays`): said by that one. */
const STAYS = 2048;

/** Records of one object a plan left for one reason. */
export interface RewindPlanLeft {
  objectApiName: string;
  reason: RewindPlanLeftReason;
  /** The user who changed them after Tr, for `changedDuringRewind`. */
  by?: string;
  /**
   * Of a rewind limited to some objects, the object not picked these records
   * need rewound with them: what adding to the objects picked lifts it.
   */
  needs?: string;
  count: number;
  /** The first of their ids: {@link count} says how many there are. */
  ids: string[];
}

/** What a plan limited to some objects says of them, beside what it does: see the module's comment. */
export interface RewindPlanLimited {
  /** The objects picked, in the checkpoint's reading order. */
  objects: string[];
  /**
   * Objects not picked that records picked need rewound with them, each with
   * how many records picked need it, in the checkpoint's reading order.
   */
  needs: Array<{ objectApiName: string; records: number }>;
  /**
   * Of the records picked it leaves, in whole or in part, for what an object
   * not picked holds, by key: why, in the rewind's words, which the verify
   * names them by.
   */
  why: ReadonlyMap<string, string>;
  /**
   * The fields left of records given back or made again, a line a record,
   * `{"Id", "fields"}`: lookups that name a record the rewind leaves deleted.
   */
  leftFields: { file: string; count: number };
}

/** What a plan sets out to do with one object, in counts. */
export interface RewindPlanObject {
  objectApiName: string;
  /** Set for an object the checkpoint does not hold: see `relationsOutside.ts`. */
  outside?: true;
  /** Records handed to the removal. */
  deleted: number;
  /** Records not sent: they go with their parent, which this pass deletes, and come back with it. */
  withParentDeleted: number;
  /** Of {@link deleted}, those Undo couldn't bring back: deleted on their own, as accepted. */
  undoCannot: number;
  /**
   * Records the second pass deletes, once they have come back with their
   * parent, or brought back for a moment as carriers.
   */
  nextPassDeleted: number;
  /**
   * Records the checkpoint does not hold brought back for a moment, with the
   * records of it they took along, and deleted again by the second pass:
   * among {@link nextPassDeleted}. Absent when there is none.
   */
  carriers?: number;
  /** Records brought back on their own. */
  broughtBack: number;
  /** Records expected back with their parent, sent nothing of their own. */
  backWithParent: number;
  /** Records the recycle bin no longer gives back, made again with new Ids. */
  recreated: number;
  /**
   * Records given back before the deletions; a record moved under a parent
   * this pass deletes is among them, and among those given back after too.
   */
  givenBackFirst: number;
  /** Records given back after the deletions, which held their values in place. */
  givenBackAfter: number;
  /** Records the second pass gives back, after the children it deletes. */
  givenBackNextPass: number;
  /** Records confirmed that no longer differ, or no longer as confirmed. */
  skipped: number;
  /**
   * Rows of a custom setting not brought back, a live row holding their
   * owner or name: the next pass brings them back once it is gone. Absent
   * when there is none.
   */
  keyTaken?: number;
}

/** What one pass of a rewind is made from. */
export interface RewindPlanInput {
  checkpoint: Pick<OrgCheckpoint, 'objects' | 'takenAt' | 'scope' | 'files'>;
  /** The first pass, or the second, which acts on what the first left. */
  pass: 1 | 2;
  /**
   * What was confirmed, as a diff's folder holds it: the preview the user
   * confirmed (`previews/<previewId>/`) — the fresh diff's own folder, when
   * the command line rewinds from the diff it just showed — or, for the
   * second pass, the folder of the first one's plan.
   */
  confirmedDir: string;
  /** The folder of the diff read as this pass began: its classes and its spooled reads. */
  freshDir: string;
  /** Tr: when the rewind began reading, on the org's clock — the first pass's fresh diff. */
  readAt: string;
  /** The users whose writes are the rewind's own: see {@link rewindWriters}. */
  ownWriters: readonly string[];
  /** Records outside a checkpoint of picked objects may go with their parent. */
  acceptOutside: boolean;
  /** Records Undo couldn't bring back may be deleted. */
  acceptNoUndo: boolean;
  /** Records the recycle bin no longer gives back may be made again, with new Ids. */
  acceptRecreate: boolean;
  /** What earlier removals of the rewind left on records, by id: see `RunRemovalOptions.removalStamps`. */
  removalStamps?: Readonly<Record<string, string>>;
  /** When earlier removals of the rewind ran, and as whom: see `RunRemovalOptions.removalSpans`. */
  removalSpans?: readonly ForgeRemovalSpan[];
  /**
   * The records the rewind's last removal left, of those whose delete was to
   * take others along: not deleted again, so what was to go with them goes on
   * its own (`rewindStays.ts`).
   */
  stays?: Pick<RecordKeySet, 'has'>;
  /**
   * The records made again so far, by the keys the checkpoint holds them by:
   * a link of one, which the diff names by its new Id, is one the first pass
   * expected back with it.
   */
  recreated?: Pick<Recreated, 'originalOf'>;
  /**
   * What was changed before the rewind's first write (`changedBeforeWriting.ts`),
   * once it was asked: no pass acts on a record changed since the read it acts
   * on, and the second never takes for its own a change in one it names.
   */
  changedBefore?: Pick<ChangedBefore, 'has' | 'mayHold' | 'gone'>;
  /**
   * Whether a record that held its checkpoint values as the rewind began, and
   * that its first pass did not write, was changed by someone though the org
   * names the rewind's user, by the fields that differ now (`TypedMeanwhile`).
   */
  typedSince?: (objectApiName: string, id: string, fields: unknown) => Promise<boolean>;
  /**
   * The objects of the checkpoint the rewind is limited to, by their API
   * names as the checkpoint holds them: see the module's comment. Absent,
   * every object.
   */
  objects?: ReadonlySet<string>;
  /**
   * The snapshot's rows of `ids` of `objectApiName`, those it holds: what a
   * plan limited to some objects reads the lookups of what it gives back and
   * makes again from. Without it, none is left.
   */
  heldRows?: (objectApiName: string, ids: readonly string[]) => AsyncIterable<OrgRow>;
  /** Where the plan is written: a folder of its own, made when missing, empty when not. */
  dir: string;
  /** Stops it between two objects. */
  signal?: AbortSignal;
}

/** One pass of a rewind, as its bricks take it. */
export interface RewindPlan {
  pass: 1 | 2;
  /** Its folder: its classes, as the second pass reads what the first set out to do. */
  dir: string;
  /** What the removal deletes, children first as the checkpoint read them. */
  deletes: SpooledRunRecords;
  /** The removal's options, as `removeRunRecords` takes them. */
  removal: Required<Pick<RunRemovalOptions, 'runStartedAt' | 'runEndedAt' | 'includeChanged'>> &
    Pick<RunRemovalOptions, 'removalStamps' | 'removalSpans'>;
  /** What is brought back from the recycle bin, parents first. */
  bringBack: IdSpool;
  /**
   * Of {@link bringBack}, the carriers: brought back for a moment with what
   * they took along, then deleted again by the second pass.
   */
  carriers: RecordKeySet;
  /**
   * The records the removal is not handed as they go with a parent it
   * deletes: told so as it reads what hangs from that parent
   * (`RunRemovalOptions.goesWithParent`), whose dates may be those an
   * earlier write of the rewind left.
   */
  goesAlong: RecordKeySet;
  /**
   * {@link goesAlong}, per object, children first: a file of one line a
   * record, its id and the record the plan hands the removal that it goes to
   * the recycle bin with (`parent`), as deep as it hangs. What the removal
   * left of those records keeps what hangs from them; the rest went with
   * them, and the rewind counts it deleted.
   */
  along: Array<{ objectApiName: string; count: number; file: string }>;
  /**
   * What goes with those it deletes and holds no place in the checkpoint: a
   * file of one line a record it hangs from (`outsideGoing`).
   */
  outsideAlong: string;
  /**
   * Of {@link goesAlong}, the records of an object a removal sets back to
   * Draft: an order past Draft would keep the parent it goes with.
   */
  alongToDraft: SpooledRunRecords;
  /** What is made again with new Ids, parents first, by the Ids the records had. */
  recreate: IdSpool;
  /** What is given its checkpoint values back, a chunk at a time. */
  giveBack: {
    beforeDeletes: IdSpool;
    afterDeletes: IdSpool;
    /** Per object given back after, the objects whose deletes its records waited for. */
    heldBy: Array<{ objectApiName: string; by: string[] }>;
  };
  /**
   * The give-back's options, as `restoreOverwrites` takes them; the stamps
   * are those known as the plan was made, to which the pass adds what its
   * undelete left.
   */
  restore: Required<Pick<SyncRestoreInput, 'changedAfter' | 'ownWriters' | 'includeChanged'>> &
    Pick<SyncRestoreInput, 'stamps'>;
  /**
   * What it does with each object it does anything with, in the checkpoint's
   * reading order, after the one outside it.
   */
  objects: RewindPlanObject[];
  /** Records deleted that Undo couldn't bring back, per object. */
  undoCannot: Array<{ objectApiName: string; count: number }>;
  /**
   * Of those, per object, the records it deletes on their own before a record
   * they point at that it deletes too: a file of one line a record, its id
   * and the ids of those records (`parents`), which the journal names.
   */
  beforeParent: Array<{ objectApiName: string; count: number; file: string }>;
  /** What it leaves that differs, per object and reason. */
  left: RewindPlanLeft[];
  /** What it does to the links between files and records: see {@link RewindPlanLinks}. */
  links: RewindPlanLinks;
  /** Set when it is limited to some objects: see {@link RewindPlanLimited}. */
  limited?: RewindPlanLimited;
}

/** Links of one class a pass writes, in a file of the plan's folder, one a line. */
export interface PlannedLinks {
  file: string;
  count: number;
}

/**
 * What a pass does to the links between files and records, each class's
 * lines written to the plan's folder as the diff writes them
 * (`fileLinkClassFileOf`), so a second pass reads them as what the first set
 * out to do.
 */
export interface RewindPlanLinks {
  /** Links added since between a file and a record that both stay: removed. */
  unlink: PlannedLinks;
  /** Links of the checkpoint removed since: inserted again, each under a new Id. */
  relink: PlannedLinks;
  /** Links whose sharing changed since: given the checkpoint's back. */
  share: PlannedLinks;
  /**
   * Files kept for what they are shared with outside a checkpoint of picked
   * objects, whose deletion was not accepted: their links to the records the
   * checkpoint holds are removed, the files left.
   */
  unlinkFrom: IdSpool;
}

/** The classes of links a pass acts on, and the plan's name for each. */
const LINK_CLASSES: ReadonlyArray<{ cls: FileLinkClass; as: 'unlink' | 'relink' | 'share' }> = [
  { cls: 'linkAdded', as: 'unlink' },
  { cls: 'linkRemoved', as: 'relink' },
  { cls: 'linkChanged', as: 'share' },
];

/**
 * The users whose writes are a rewind's own: the one it writes as, and the
 * org's Automated Process, whose writes answer its own. Where people sign in
 * as the user SandForge connects as, their changes cannot be told from it.
 */
export function rewindWriters(
  takenBy: Pick<CheckpointTakenBy, 'automatedProcessUserId'>,
  userId: string,
): string[] {
  return [userId, takenBy.automatedProcessUserId].filter(
    (id): id is string => typeof id === 'string' && id !== '',
  );
}

/**
 * Why the records of `objectApiName` given back after the deletions are said
 * to have waited, beside the org's words when one is still refused.
 */
export function heldInPlaceReason(objectApiName: string, by: readonly string[]): string {
  const children = by.length > 0 ? by.join(', ') : 'child';
  return (
    `${objectApiName}: given back once the ${children} records hanging from it that the rewind ` +
    'deletes were gone, as those records held some of its values in place'
  );
}

// ─── Reading and writing a diff's files ──────────────────────────────────────

/** A date as the org gives it, `+0000` or `Z`, in milliseconds; NaN for anything else. */
function dateMs(value: unknown): number {
  const at = orgDateTime(value);
  return at === null ? Number.NaN : Date.parse(at);
}

/** The id a line of a diff's file names. */
function idOf(row: OrgRow, file: string): string {
  const id = row.Id;
  if (typeof id !== 'string' || !RECORD_ID.test(id)) {
    throw new Error(`A line of ${file} names no record: the diff it was read from is not whole.`);
  }
  return id;
}

/** The rows of a diff's file, or none when it holds none: a class nobody fell into has no file. */
async function* rowsOf(file: string): AsyncGenerator<OrgRow> {
  try {
    for await (const row of spooledRows(file)) yield row;
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

/** Where a plan names the records it deletes before a record they point at, of one object. */
function beforeParentFileOf(dir: string, objectApiName: string): string {
  return join(dir, `${sanitizeSoqlObjectName(objectApiName)}.beforeParent.ndjson`);
}

/** Where a plan names the records of one object that go with a record it deletes. */
function alongFileOf(dir: string, objectApiName: string): string {
  return join(dir, `${sanitizeSoqlObjectName(objectApiName)}.along.ndjson`);
}

/** Where a plan names what goes with the records it deletes and is not of the checkpoint. */
function outsideAlongFileOf(dir: string): string {
  return join(dir, 'outside.along.ndjson');
}

/** The lines of one class of one object, written to the plan's folder as the preview writes them. */
class ClassLines {
  private lines: string[] = [];
  private written = false;

  constructor(readonly file: string) {}

  async add(line: OrgRow): Promise<void> {
    this.lines.push(`${JSON.stringify(line)}\n`);
    if (this.lines.length >= LINES_PER_WRITE) await this.flush();
  }

  async flush(): Promise<void> {
    if (this.lines.length === 0) return;
    const text = this.lines.join('');
    this.lines = [];
    await appendFile(this.file, text, {
      encoding: 'utf8',
      mode: CHECKPOINT_FILE_MODE,
      flag: this.written ? 'a' : 'w',
    });
    this.written = true;
  }
}

/** The records of an object left for each reason, counted, the first of them named. */
class LeftTally {
  private readonly entries = new Map<string, RewindPlanLeft>();

  add(
    objectApiName: string,
    reason: RewindPlanLeftReason,
    id: string,
    by?: string,
    needs?: string,
  ): void {
    const at = `${objectApiName}\u0000${reason}\u0000${by ?? ''}\u0000${needs ?? ''}`;
    let entry = this.entries.get(at);
    if (!entry) {
      entry = {
        objectApiName,
        reason,
        ...(by !== undefined ? { by } : {}),
        ...(needs !== undefined ? { needs } : {}),
        count: 0,
        ids: [],
      };
      this.entries.set(at, entry);
    }
    entry.count++;
    if (entry.ids.length < LEFT_IDS_NAMED) entry.ids.push(id);
  }

  all(order: ReadonlyMap<string, number>): RewindPlanLeft[] {
    const text = (a: string | undefined, b: string | undefined): number =>
      (a ?? '') < (b ?? '') ? -1 : (a ?? '') > (b ?? '') ? 1 : 0;
    return [...this.entries.values()].sort(
      (a, b) =>
        (order.get(a.objectApiName) ?? 0) - (order.get(b.objectApiName) ?? 0) ||
        text(a.reason, b.reason) ||
        text(a.by, b.by) ||
        text(a.needs, b.needs),
    );
  }
}

/**
 * A custom setting's key, as its rows are told apart by it: an owner by its
 * id's first fifteen characters, a name as it is, case and all.
 */
function settingKeyOf(field: string, value: unknown): string | undefined {
  if (typeof value !== 'string' || value === '') return undefined;
  return field === 'SetupOwnerId' && RECORD_ID.test(value) ? value.slice(0, 15) : value;
}

/**
 * The rows of a custom setting a pass does not bring back, by id: those to
 * bring back, of `classes` in the plan's folder, whose key — as the row came
 * to the recycle bin, which the undelete brings it back with — a live row
 * holds that the fresh diff read stamped since. A row live and unchanged
 * since the checkpoint holds the key it held then, beside the row to bring
 * back: the checkpoint held both, as they are put back.
 */
async function keyTakenOf(
  object: CheckpointObject,
  freshDir: string,
  dir: string,
  classes: readonly ActedClass[],
): Promise<RecordKeySet> {
  const waiting = new RecordKeySet();
  if (object.customSetting === undefined) return waiting;
  const wanted = customSettingKeyOf(object.customSetting).toLowerCase();
  const field = object.fields.find((name) => name.toLowerCase() === wanted);
  if (field === undefined) return waiting;
  const back = new RecordKeySet();
  for (const cls of classes) {
    const file = classFileOf(dir, object.objectApiName, cls);
    for await (const row of rowsOf(file)) back.add(idOf(row, file));
  }
  if (back.size === 0) return waiting;
  const taken = new Set<string>();
  for await (const row of rowsOf(liveSpoolOf(freshDir, object.objectApiName))) {
    const key = settingKeyOf(field, row[field]);
    if (key !== undefined) taken.add(key);
  }
  if (taken.size === 0) return waiting;
  for await (const row of rowsOf(deletedSpoolOf(freshDir, object.objectApiName))) {
    if (typeof row.Id !== 'string' || !back.has(row.Id)) continue;
    const key = settingKeyOf(field, row[field]);
    if (key !== undefined && taken.has(key)) waiting.add(row.Id);
  }
  return waiting;
}

/** The counts of an object's plan, as they fill. */
function emptyCounts(objectApiName: string): RewindPlanObject {
  return {
    objectApiName,
    deleted: 0,
    withParentDeleted: 0,
    undoCannot: 0,
    nextPassDeleted: 0,
    broughtBack: 0,
    backWithParent: 0,
    recreated: 0,
    givenBackFirst: 0,
    givenBackAfter: 0,
    givenBackNextPass: 0,
    skipped: 0,
  };
}

/** Whether a plan does anything with an object, or skips something of it. */
function planned(counts: RewindPlanObject): boolean {
  return Object.entries(counts).some(([key, value]) => key !== 'objectApiName' && value !== 0);
}

/**
 * Who changed records of an object after Tr, read from the fresh diff's
 * reads: the rewind's own users, or someone else, by index into `users`.
 */
interface ChangedAfter {
  own: RecordKeySet;
  /** Flags: the other user's place in `users`, plus one. */
  other: RecordKeySet;
}

// ─── The links between files and records ─────────────────────────────────────

/** A link by its two ends, as the diffs tell it: a link inserted again has a new Id. */
function linkKeyOf(row: { ContentDocumentId: string; LinkedEntityId: string }): string {
  return `${row.ContentDocumentId.slice(0, 15)}:${row.LinkedEntityId.slice(0, 15)}`;
}

/** A line of a diff's links, read as its class writes it, or the diff is not whole. */
function linkLineOf(
  row: OrgRow,
  cls: FileLinkClass,
  file: string,
): { Id: string; ContentDocumentId: string; LinkedEntityId: string } {
  const schema = cls === 'linkChanged' ? fileLinkChangedLineSchema : fileLinkLineSchema;
  const parsed = schema.safeParse(row);
  if (!parsed.success) {
    throw new Error(`A line of ${file} names no link: the diff it was read from is not whole.`);
  }
  return parsed.data;
}

/** What a pass plans of links is made from. */
interface LinksInput {
  confirmedDir: string;
  freshDir: string;
  dir: string;
  pass: 1 | 2;
  /** Whether this pass deletes a record, a file among them: its links go with it. */
  deleted: (id: string) => boolean;
  /**
   * For the second pass, what the first brought back or made again, by the
   * Ids the reads named it by then or the record made again has now: its
   * links were expected with it.
   */
  earlier: (id: string) => boolean;
  left: LeftTally;
}

/** The links of a plan that writes none. */
function noLinks(dir: string): Pick<RewindPlanLinks, 'unlink' | 'relink' | 'share'> {
  return {
    unlink: { file: fileLinkClassFileOf(dir, 'linkAdded'), count: 0 },
    relink: { file: fileLinkClassFileOf(dir, 'linkRemoved'), count: 0 },
    share: { file: fileLinkClassFileOf(dir, 'linkChanged'), count: 0 },
  };
}

/** Plan each class of links: see the module's comment. */
async function planLinks(
  input: LinksInput,
): Promise<Pick<RewindPlanLinks, 'unlink' | 'relink' | 'share'>> {
  const planned: Partial<Record<'unlink' | 'relink' | 'share', PlannedLinks>> = {};
  for (const { cls, as } of LINK_CLASSES) {
    const confirmed = new Set<string>();
    const confirmedFile = fileLinkClassFileOf(input.confirmedDir, cls);
    for await (const row of rowsOf(confirmedFile)) {
      confirmed.add(linkKeyOf(linkLineOf(row, cls, confirmedFile)));
    }
    const file = fileLinkClassFileOf(input.freshDir, cls);
    const lines = new ClassLines(fileLinkClassFileOf(input.dir, cls));
    let count = 0;
    for await (const row of rowsOf(file)) {
      const link = linkLineOf(row, cls, file);
      // Gone with its file, or its record: nothing of it to write.
      if (input.deleted(link.ContentDocumentId) || input.deleted(link.LinkedEntityId)) continue;
      const expected =
        input.pass === 2 &&
        cls === 'linkRemoved' &&
        (input.earlier(link.ContentDocumentId) || input.earlier(link.LinkedEntityId));
      if (!confirmed.has(linkKeyOf(link)) && !expected) {
        input.left.add(FILE_LINK_OBJECT, 'changedSincePreview', link.Id);
        continue;
      }
      await lines.add(row);
      count++;
    }
    await lines.flush();
    planned[as] = { file: lines.file, count };
  }
  const none = noLinks(input.dir);
  return {
    unlink: planned.unlink ?? none.unlink,
    relink: planned.relink ?? none.relink,
    share: planned.share ?? none.share,
  };
}

// ─── A rewind of some objects ────────────────────────────────────────────────

/** The classes whose records a rewind brings back from the recycle bin. */
const BROUGHT_BACK: readonly ActedClass[] = ['inBin', 'withParent', 'deletedWhileTaken', 'carrier'];

/** The stamps and the id of a snapshot's row, which name no record to keep a lookup to. */
const NOT_LOOKUPS: ReadonlySet<string> = new Set([
  'id',
  'createdbyid',
  'lastmodifiedbyid',
  'systemmodstamp',
  'createddate',
  'lastmodifieddate',
]);

/** What a plan limited to some objects reads before it plans: see {@link limitsOf}. */
interface Limits {
  /**
   * By key, the records the rewind brings back from the recycle bin: of the
   * objects picked on their own, and whatever comes back with one of them,
   * whichever its object.
   */
  comes: ReadonlySet<string>;
  /** By key, the records picked to bring back or make again it leaves for a parent it leaves deleted, with the object that parent needs. */
  left: ReadonlyMap<string, string | undefined>;
  /** By key, the lookups of records given back or made again that name a record it leaves deleted. */
  fields: ReadonlyMap<string, { fields: string[]; needs: string | undefined }>;
}

/** The ids `fields` of `row` name, by key: the parents of a record through them. */
function keysIn(fields: readonly string[], row: OrgRow): string[] {
  return fields.flatMap((field) => {
    const parent = row[field];
    return typeof parent === 'string' && RECORD_ID.test(parent) ? [parent.slice(0, 15)] : [];
  });
}

/**
 * The fields of a snapshot's row that name a record `absent` holds, each with
 * the object it needs; of `among` alone, when given — the fields a give-back
 * writes.
 */
function namingAbsent(
  row: OrgRow,
  absent: ReadonlyMap<string, string | undefined>,
  among: readonly string[] | undefined,
): Array<{ field: string; needs: string | undefined }> {
  const wanted = among === undefined ? undefined : new Set(among.map((f) => f.toLowerCase()));
  return Object.entries(row).flatMap(([field, value]) => {
    const name = field.toLowerCase();
    if (NOT_LOOKUPS.has(name) || (wanted !== undefined && !wanted.has(name))) return [];
    if (typeof value !== 'string' || !RECORD_ID.test(value)) return [];
    const key = value.slice(0, 15);
    return absent.has(key) ? [{ field, needs: absent.get(key) }] : [];
  });
}

/**
 * What a plan limited to the objects `picked` says yes to reads of the fresh
 * diff before it plans, every object's:
 *
 * - what comes back: the records of the objects picked brought back on their
 *   own, and, as far down as it goes, what comes back with one of them — a
 *   carrier of an object not picked is not brought back;
 * - what the rewind of every object would bring back or make again that this
 *   one leaves deleted: the records of the objects not picked, and those
 *   picked that come back only with a parent left in the bin, or are made
 *   again under one — each with the object not picked that lifts it;
 * - read from the snapshot, the lookups of what it gives back or makes again
 *   that name such a record, parents first: the org refuses them.
 */
async function limitsOf(
  input: RewindPlanInput,
  objects: readonly CheckpointObject[],
  picked: (objectApiName: string) => boolean,
): Promise<Limits> {
  const { freshDir, heldRows } = input;
  const ownerOf = new Map<string, string>();
  const classOf = new Map<string, ActedClass>();
  for (const object of objects) {
    for (const cls of [...BROUGHT_BACK, 'toRecreate', 'comesBackWithParent'] as const) {
      const file = classFileOf(freshDir, object.objectApiName, cls);
      for await (const row of rowsOf(file)) {
        const key = idOf(row, file).slice(0, 15);
        ownerOf.set(key, object.objectApiName);
        classOf.set(key, cls);
      }
    }
  }
  // What comes back with a parent, and the parents it went with, as the bin holds it.
  const parentsOf = new Map<string, string[]>();
  for (const object of objects) {
    if (object.cascadeParents.length === 0) continue;
    for await (const row of rowsOf(deletedSpoolOf(freshDir, object.objectApiName))) {
      if (typeof row.Id !== 'string' || !RECORD_ID.test(row.Id)) continue;
      const key = row.Id.slice(0, 15);
      const cls = classOf.get(key);
      if (cls === 'withParent' || cls === 'comesBackWithParent') {
        parentsOf.set(key, keysIn(object.cascadeParents, row));
      }
    }
  }
  const comes = new Set<string>();
  for (const [key, cls] of classOf) {
    const alone = cls === 'inBin' || cls === 'deletedWhileTaken' || cls === 'carrier';
    if (alone && picked(ownerOf.get(key) ?? '')) comes.add(key);
  }
  for (let grew = comes.size > 0; grew;) {
    grew = false;
    for (const [key, parents] of parentsOf) {
      if (comes.has(key) || !parents.some((parent) => comes.has(parent))) continue;
      comes.add(key);
      grew = true;
    }
  }
  /** The object not picked a record left in the bin needs: its own, or its parent's. */
  const needsOf = (key: string, seen: Set<string> = new Set()): string | undefined => {
    const owner = ownerOf.get(key);
    if (owner === undefined || seen.has(key)) return undefined;
    if (!picked(owner)) return owner;
    seen.add(key);
    for (const parent of parentsOf.get(key) ?? []) {
      if (comes.has(parent)) continue;
      const needs = needsOf(parent, seen);
      if (needs !== undefined) return needs;
    }
    return undefined;
  };
  const absent = new Map<string, string | undefined>();
  const left = new Map<string, string | undefined>();
  for (const [key, cls] of classOf) {
    if (comes.has(key) || cls === 'comesBackWithParent') continue;
    const owner = ownerOf.get(key) ?? '';
    if (!picked(owner)) {
      absent.set(key, owner);
    } else if (cls === 'withParent') {
      const needs = needsOf(key);
      left.set(key, needs);
      absent.set(key, needs);
    }
  }

  const fields = new Map<string, { fields: string[]; needs: string | undefined }>();
  if (heldRows === undefined) return { comes, left, fields };
  for (const object of [...objects].reverse()) {
    const name = object.objectApiName;
    if (!picked(name)) continue;
    const cascade = new Set(object.cascadeParents.map((field) => field.toLowerCase()));
    // Made again under a parent left deleted it cannot be; with a lookup to one, without it.
    const remade: string[] = [];
    const remadeFile = classFileOf(freshDir, name, 'toRecreate');
    for await (const row of rowsOf(remadeFile)) remade.push(idOf(row, remadeFile));
    if (remade.length > 0) {
      for await (const row of heldRows(name, remade)) {
        if (typeof row.Id !== 'string' || !RECORD_ID.test(row.Id)) continue;
        const key = row.Id.slice(0, 15);
        const named = namingAbsent(row, absent, undefined);
        if (named.length === 0) continue;
        const parent = named.find(({ field }) => cascade.has(field.toLowerCase()));
        if (parent !== undefined) {
          left.set(key, parent.needs);
          absent.set(key, parent.needs);
        } else {
          fields.set(key, { fields: named.map(({ field }) => field), needs: named[0].needs });
        }
      }
    }
    // Given back: the fields that differ of what changed since; every field
    // of what comes back, given its values once back.
    const given = new Map<string, { id: string; differ: string[] | undefined }>();
    const givenFile = classFileOf(freshDir, name, 'giveBack');
    for await (const row of rowsOf(givenFile)) {
      const id = idOf(row, givenFile);
      const differ = Array.isArray(row.fields)
        ? row.fields.filter((field): field is string => typeof field === 'string')
        : undefined;
      given.set(id.slice(0, 15), { id, differ });
    }
    for (const cls of ['inBin', 'withParent'] as const) {
      const file = classFileOf(freshDir, name, cls);
      for await (const row of rowsOf(file)) {
        const id = idOf(row, file);
        if (comes.has(id.slice(0, 15))) given.set(id.slice(0, 15), { id, differ: undefined });
      }
    }
    if (given.size === 0) continue;
    for await (const row of heldRows(
      name,
      [...given.values()].map(({ id }) => id),
    )) {
      if (typeof row.Id !== 'string' || !RECORD_ID.test(row.Id)) continue;
      const key = row.Id.slice(0, 15);
      const held = given.get(key);
      if (held === undefined) continue;
      const named = namingAbsent(row, absent, held.differ);
      if (named.length > 0) {
        fields.set(key, { fields: named.map(({ field }) => field), needs: named[0].needs });
      }
    }
  }
  return { comes, left, fields };
}

/** Why a plan limited to some objects leaves a record picked, in the words the verify names it by. */
function limitedWords(reason: RewindPlanLeftReason, needs: string | undefined): string {
  const add = needs !== undefined ? ` Rewind ${needs} with it to put it back.` : '';
  const of = needs ?? 'an object this rewind was not limited to';
  switch (reason) {
    case 'needsUnpickedParent':
      return (
        `Left: it comes back only with a parent this rewind leaves deleted, or a lookup of it ` +
        `names a record this rewind leaves deleted (${of}), which the org refuses to point at.${add}`
      );
    case 'heldByUnpicked':
      return (
        `Given back but for the values records of ${of} created since hold in place: this rewind ` +
        `leaves them, so the org refuses to change those values.${add}`
      );
    case 'outsideNotAccepted':
      return (
        `Kept: records of ${of} created since hang from it, which its deletion would delete too, ` +
        `and deleting them was not accepted.${add}`
      );
    case 'contactKept':
      return (
        `Kept: the relation of a contact made since to its own account, which Salesforce ` +
        `deletes only with the contact, and this rewind leaves the contact (${of}).${add}`
      );
    default:
      return (
        `Kept: records of ${of} this rewind leaves as they are hang from it: its deletion would ` +
        `delete them too, or Salesforce refuses it while they are there.${add}`
      );
  }
}

// ─── The plan ────────────────────────────────────────────────────────────────

/**
 * Make one pass of a rewind: see the module's comment.
 *
 * @throws {OrgReadStopped} When it was stopped.
 * @throws When its folder is not empty, a date it is given is not one, or a
 *   diff's files are not whole.
 */
export async function rewindPlan(input: RewindPlanInput): Promise<RewindPlan> {
  const { checkpoint, pass, confirmedDir, freshDir, dir, signal } = input;
  const t1 = Date.parse(checkpoint.takenAt);
  if (!Number.isFinite(t1)) throw new Error(`Not a date: ${checkpoint.takenAt}`);
  const tr = Date.parse(input.readAt);
  if (!Number.isFinite(tr)) throw new Error(`Not a date: ${input.readAt}`);
  /** What the org dates no later than this was made before Tr. */
  const before = tr - ORG_DATE_GRAIN_MS;
  await makePrivateDir(dir);
  if ((await readdir(dir)).length > 0) {
    throw new Error(`A rewind's plan is written to a folder of its own: ${dir} is not empty.`);
  }
  const stopped = (): void => {
    if (signal?.aborted) throw new OrgReadStopped();
  };

  // Its parents read as the org deletes them, whenever the checkpoint was
  // taken: an entitlement goes before its account, never along with it.
  const objects = [...checkpoint.objects]
    .map(withRefusedParents)
    .sort((a, b) => a.readOrder - b.readOrder);
  const order = new Map(objects.map(({ objectApiName }, at) => [objectApiName, at]));
  const counts = new Map(
    objects.map(({ objectApiName }) => [objectApiName, emptyCounts(objectApiName)]),
  );
  const countsOf = (objectApiName: string): RewindPlanObject =>
    counts.get(objectApiName) ?? emptyCounts(objectApiName);
  const owners = new Set(input.ownWriters.map((id) => id.slice(0, 15)));
  const stampOf = new Map(
    Object.entries(input.removalStamps ?? {}).map(([id, at]) => [id.slice(0, 15), dateMs(at)]),
  );
  /** Whether a row's last change after Tr is the rewind's own: by its users, or no later than its stamp. */
  const ownChange = (row: OrgRow): boolean => isOwnChange(row, before, owners, stampOf);
  /** Whether a row's last change is no later than Tr, or a write of the rewind's own. */
  const unchangedSince = (row: OrgRow): boolean => {
    const modified = dateMs(row.LastModifiedDate);
    const stamp = stampOf.get(String(row.Id).slice(0, 15)) ?? Number.NaN;
    return modified <= before || modified <= stamp;
  };
  const idsIn = (fields: readonly string[], row: OrgRow): string[] =>
    fields.flatMap((field) => {
      const parent = row[field];
      return typeof parent === 'string' && RECORD_ID.test(parent) ? [parent] : [];
    });
  /**
   * By the key of a task, the email made or brought back since that names it.
   * No lookup of the task says so, and the org deletes it with that email all
   * the same: sent after it, the task was gone already, and the rewind said
   * someone had deleted it.
   */
  const emailOf = await emailsMadeSince(input.freshDir, order);
  const cascadeOf = (object: CheckpointObject, row: OrgRow): string[] => {
    const email = object.objectApiName === TASK ? emailOf.get(String(row.Id).slice(0, 15)) : null;
    return [...(email ? [email] : []), ...idsIn(object.cascadeParents, row)];
  };
  /** The records `row` points at through a lookup that restricts their delete. */
  const restrictOf = (object: CheckpointObject, row: OrgRow): string[] =>
    idsIn(object.restrictParents ?? [], row);
  const left = new LeftTally();

  // ─── A rewind of some objects: what it brings back, and what it leaves ───
  const isPicked = (objectApiName: string): boolean =>
    input.objects === undefined || input.objects.has(objectApiName);
  const limits = input.objects !== undefined ? await limitsOf(input, objects, isPicked) : undefined;
  /** Of a plan limited to some objects, the records picked it leaves for what is not, by key: why. */
  const why = new Map<string, string>();
  /** Per object not picked, the records picked that need it. */
  const needed = new Map<string, RecordKeySet>();
  const leftFieldLines = new ClassLines(join(dir, 'leftFields.ndjson'));
  let leftFieldCount = 0;
  const leaveFor = (
    objectApiName: string,
    reason: RewindPlanLeftReason,
    id: string,
    needs: string | undefined,
  ): void => {
    left.add(objectApiName, reason, id, undefined, needs);
    why.set(id.slice(0, 15), limitedWords(reason, needs));
    if (needs === undefined) return;
    let records = needed.get(needs);
    if (!records) {
      records = new RecordKeySet();
      needed.set(needs, records);
    }
    records.add(id);
  };
  /** The records of the objects picked it gives back changed since; flags: their object's place, plus one. */
  const givenBack = new RecordKeySet();

  /** Every record this pass would delete, before what it keeps out; flags: its object's place, plus one. */
  const toDelete = new RecordKeySet();
  /** Records kept out of the deletion, or left, each flagged with why. */
  const kept = new RecordKeySet();
  /** Records to come back with their parent, and be deleted by the second pass. */
  const comesBack = new RecordKeySet();
  /** Records brought back for a moment as carriers, deleted again by the second pass. */
  const carriers = new RecordKeySet();
  /** Records to delete that were confirmed as carriers: brought back for a moment, by this rewind. */
  const carried = new RecordKeySet();
  const users: string[] = [];

  // ─── Confirmed ∩ fresh, class by class, an object at a time ───
  for (const object of objects) {
    stopped();
    const name = object.objectApiName;
    const picked = isPicked(name);
    const place = (order.get(name) ?? 0) + 1;
    const tally = countsOf(name);
    const confirmed = new RecordKeySet();
    for (const cls of ACTED) {
      const file = classFileOf(confirmedDir, name, cls);
      for await (const row of rowsOf(file)) confirmed.add(idOf(row, file), CLASS_FLAG[cls]);
    }
    const after =
      pass === 2 ? await changedAfterOf(freshDir, name, before, owners, stampOf, users) : undefined;

    const lines = new Map<ActedClass, ClassLines>();
    const lineOf = (cls: ActedClass): ClassLines => {
      let held = lines.get(cls);
      if (!held) {
        held = new ClassLines(classFileOf(dir, name, cls));
        lines.set(cls, held);
      }
      return held;
    };
    for (const cls of ACTED) {
      // Of an object not picked, only what rewinding those picked brings
      // about: its children created since that come back with a parent the
      // rewind brings back, deleted again — found back by the second pass.
      if (!picked && cls !== 'comesBackWithParent' && cls !== 'createdSince') continue;
      const file = classFileOf(freshDir, name, cls);
      for await (const row of rowsOf(file)) {
        const id = idOf(row, file);
        // One confirmed to be made again that Salesforce had written already, taken for the
        // checkpoint's under the Id it has now: given its values as one made is.
        const madeOf =
          cls === 'giveBack' ? input.recreated?.originalOf(id.slice(0, 15)) : undefined;
        const isConfirmed =
          (confirmed.flagsOf(id) & CONFIRMED_AS[cls]) !== 0 ||
          (madeOf !== undefined && (confirmed.flagsOf(madeOf) & CLASS_FLAG.toRecreate) !== 0);
        if (
          !picked &&
          !(pass === 2
            ? isConfirmed
            : cls === 'comesBackWithParent' && isConfirmed && limits?.comes.has(id.slice(0, 15)))
        ) {
          continue;
        }
        if (isConfirmed) confirmed.add(id, STILL_TO_DO);
        if (isConfirmed && DELETED.has(cls) && (confirmed.flagsOf(id) & CLASS_FLAG.carrier) !== 0) {
          carried.add(id);
        }
        const other = after?.other.flagsOf(id) ?? 0;
        const early = input.changedBefore;
        const ownSince =
          picked &&
          after?.own.has(id) === true &&
          early?.mayHold(name, id) !== true &&
          (isConfirmed ||
            cls !== 'giveBack' ||
            (await input.typedSince?.(name, id, row.fields)) !== true);
        if (other > 0 || early?.has(name, id) === true || !(isConfirmed || ownSince)) {
          const reason = other > 0 ? 'changedDuringRewind' : 'changedSincePreview';
          left.add(name, reason, id, other > 0 ? users[other - 1] : undefined);
          if (DELETED.has(cls) && early?.gone(id) !== true) kept.add(id, LEFT_FLAG[reason]);
          continue;
        }
        if (limits !== undefined && picked) {
          const key = id.slice(0, 15);
          // Its parent stays in the bin: it does not come back, nothing to delete again.
          if (cls === 'comesBackWithParent' && !limits.comes.has(key)) continue;
          if ((cls === 'withParent' || cls === 'toRecreate') && limits.left.has(key)) {
            leaveFor(name, 'needsUnpickedParent', id, limits.left.get(key));
            continue;
          }
          const lookups = limits.fields.get(key);
          if (
            lookups !== undefined &&
            (cls === 'giveBack' || cls === 'toRecreate' || cls === 'inBin' || cls === 'withParent')
          ) {
            leaveFor(name, 'needsUnpickedParent', id, lookups.needs);
            await leftFieldLines.add({ Id: id, fields: lookups.fields });
            leftFieldCount++;
            const differ = Array.isArray(row.fields) ? row.fields : [];
            const rest = differ.filter(
              (field) =>
                typeof field === 'string' &&
                !lookups.fields.some((held) => held.toLowerCase() === field.toLowerCase()),
            );
            // Nothing else of it to give back.
            if (cls === 'giveBack' && differ.length > 0 && rest.length === 0) continue;
          }
        }
        // A record made again gets a new Id: made only once that was accepted.
        if (cls === 'toRecreate' && !input.acceptRecreate) {
          left.add(name, 'recreateNotAccepted', id);
          continue;
        }
        await lineOf(cls).add(cls === 'giveBack' ? row : { Id: id });
        if (cls === 'giveBack' && limits !== undefined) givenBack.add(id, place);
        if (DELETED.has(cls)) {
          toDelete.add(id, place);
          if (input.stays?.has(id)) kept.add(id, STAYS);
        } else if (cls === 'comesBackWithParent') {
          comesBack.add(id);
          tally.nextPassDeleted++;
        } else if (cls === 'carrier') {
          comesBack.add(id);
          carriers.add(id);
          tally.carriers = (tally.carriers ?? 0) + 1;
          tally.nextPassDeleted++;
        } else if (cls === 'inBin' || cls === 'deletedWhileTaken') tally.broughtBack++;
        else if (cls === 'withParent') tally.backWithParent++;
        else if (cls === 'toRecreate') tally.recreated++;
        // What comes back from the bin comes back with the values it had
        // when deleted: given back once it is back.
        if (cls === 'inBin' || cls === 'withParent') await lineOf('giveBack').add({ Id: id });
      }
    }
    for (const held of lines.values()) await held.flush();
    // Of an object not picked, what it does not rewind is not skipped: it was not asked.
    tally.skipped = picked ? confirmed.count((flags) => (flags & STILL_TO_DO) === 0) : 0;
  }
  await leftFieldLines.flush();

  // ─── A rewind of some objects: what records not picked hold ───
  /** Of the records kept for what hangs from them, by key, the object not picked that holds them. */
  const keptNeeds = new Map<string, string>();
  /**
   * Records of an object not picked, made since T1 and unchanged since Tr,
   * that go with a parent the rewind deletes once that was accepted: the
   * relations of the contacts a rewind of contacts alone deletes.
   */
  const alongUnpicked = new RecordKeySet();
  if (limits !== undefined) {
    /** Of the records given back, those records not picked created since hang from, said once. */
    const heldSaid = new RecordKeySet();
    for (const object of objects) {
      const name = object.objectApiName;
      const restricts = object.restrictParents ?? [];
      if (isPicked(name) || object.cascadeParents.length + restricts.length === 0) continue;
      // Created since, or brought back since: the rewind of every object deletes them.
      const staying = new RecordKeySet();
      for (const cls of DELETED) {
        const file = classFileOf(freshDir, name, cls);
        for await (const row of rowsOf(file)) staying.add(idOf(row, file));
      }
      const deletingContacts =
        name === ACCOUNT_CONTACT_RELATION
          ? await contactAccountsOf(freshDir, (id) => toDelete.has(id))
          : undefined;
      for await (const row of rowsOf(liveSpoolOf(freshDir, name))) {
        if (typeof row.Id !== 'string' || !RECORD_ID.test(row.Id)) continue;
        // Deleted again by this pass, come back with a parent: it holds nothing.
        if (toDelete.has(row.Id)) continue;
        const created = staying.has(row.Id);
        // As the removal tells one that goes with its parent: made since T1,
        // unchanged since Tr — or a contact's direct relation, whatever its
        // dates, which goes only with its contact.
        const along =
          created &&
          (dateMs(row.CreatedDate) >= t1 ||
            (name === TASK && toDelete.has(emailOf.get(row.Id.slice(0, 15)) ?? '')) ||
            (deletingContacts !== undefined && directOf(row, deletingContacts))) &&
          dateMs(row.LastModifiedDate) <= before;
        if (along && input.acceptOutside) alongUnpicked.add(row.Id);
        // Live, it has Salesforce refuse the delete of what it names so: one
        // that goes with a parent the rewind deletes goes before it.
        const goesToo =
          along &&
          input.acceptOutside === true &&
          cascadeOf(object, row).some((parent) => toDelete.has(parent) && !kept.has(parent));
        for (const parent of goesToo ? [] : restrictOf(object, row)) {
          if (!toDelete.has(parent) || kept.has(parent)) continue;
          keptNeeds.set(parent.slice(0, 15), name);
          kept.add(parent, LEFT_FLAG.holdsLeft);
        }
        for (const parent of cascadeOf(object, row)) {
          const deleting = toDelete.flagsOf(parent);
          if (deleting > 0) {
            if (kept.has(parent) || (along && input.acceptOutside)) continue;
            const of = objects[deleting - 1].objectApiName;
            keptNeeds.set(parent.slice(0, 15), name);
            if (along) {
              kept.add(parent, LEFT_FLAG.outsideNotAccepted);
              leaveFor(of, 'outsideNotAccepted', parent, name);
            } else {
              // The removal keeps it for them all the same: older than T1, or changed since Tr.
              kept.add(parent, LEFT_FLAG.holdsLeft);
            }
            continue;
          }
          const giving = givenBack.flagsOf(parent);
          if (created && giving > 0 && heldSaid.add(parent)) {
            leaveFor(objects[giving - 1].objectApiName, 'heldByUnpicked', parent, name);
          }
        }
      }
    }
  }

  // ─── What is kept out of the deletion ───
  // A carrier brought back for a moment came back with what hangs from it
  // outside the checkpoint, in the recycle bin before the rewind: it goes
  // back there with it.
  if (checkpoint.scope.mode === 'picked' && !input.acceptOutside) {
    for (const object of objects) {
      const file = classFileOf(freshDir, object.objectApiName, 'outsideParents');
      for await (const row of rowsOf(file)) {
        const id = idOf(row, file);
        if (!toDelete.has(id) || kept.has(id) || carried.has(id)) continue;
        kept.add(id, LEFT_FLAG.outsideNotAccepted);
        left.add(object.objectApiName, 'outsideNotAccepted', id);
      }
    }
  }
  // A contact's relation to its own account, the direct one, goes only with
  // the contact. One changed after Tr — as the rewind read the org — no
  // longer goes with it by the dates the removal reads: sent on its own
  // before its contact, Salesforce would refuse it, and the removal keeps
  // the contact for it all the same. Kept, as changed while the rewind ran,
  // and what its deletion would take along kept with it.
  for await (const { row, by } of directChangedAfter(freshDir, order, toDelete, kept, before)) {
    const id = idOf(row, liveSpoolOf(freshDir, ACCOUNT_CONTACT_RELATION));
    if (dateMs(row.LastModifiedDate) <= (stampOf.get(id.slice(0, 15)) ?? Number.NaN)) continue;
    kept.add(id, LEFT_FLAG.changedDuringRewind);
    left.add(ACCOUNT_CONTACT_RELATION, 'changedDuringRewind', id, by);
  }
  // So is the task of an email it deletes, changed after Tr: the email would
  // take along what was typed on it.
  for await (const row of emailOf.size > 0 ? rowsOf(liveSpoolOf(freshDir, TASK)) : []) {
    const email = emailOf.get(String(row.Id).slice(0, 15));
    if (email === undefined || !toDelete.has(email) || kept.has(email)) continue;
    if (!toDelete.has(row.Id) || kept.has(row.Id) || unchangedSince(row) || ownChange(row))
      continue;
    const id = idOf(row, liveSpoolOf(freshDir, TASK));
    kept.add(id, LEFT_FLAG.changedDuringRewind);
    const by = typeof row.LastModifiedById === 'string' ? row.LastModifiedById : undefined;
    left.add(TASK, 'changedDuringRewind', id, by);
  }
  // A record kept holds its parent, and that one its own, as far up as they go:
  // the parent whose delete would take it along, and the record whose delete
  // Salesforce refuses while it is there, as a case's account. Sent all the
  // same, the account was refused, and its 2,971 contacts, counted as going
  // with it, stayed for no reason said, live.
  const holding: Array<{ object: CheckpointObject; file: string }> = objects.map((object) => ({
    object,
    file: liveSpoolOf(freshDir, object.objectApiName),
  }));
  for (let grew = kept.size > 0; grew;) {
    stopped();
    grew = false;
    for (const { object, file } of holding) {
      for await (const row of rowsOf(file)) {
        if (!kept.has(row.Id)) continue;
        const needs = keptNeeds.get(String(row.Id).slice(0, 15));
        for (const parent of [...cascadeOf(object, row), ...restrictOf(object, row)]) {
          if (!toDelete.has(parent) || kept.has(parent)) continue;
          kept.add(parent, LEFT_FLAG.holdsLeft);
          if (needs !== undefined) keptNeeds.set(parent.slice(0, 15), needs);
          grew = true;
        }
      }
    }
  }
  for (const { object, file } of holding) {
    for await (const row of rowsOf(file)) {
      if (toDelete.has(row.Id) && kept.flagsOf(row.Id) === LEFT_FLAG.holdsLeft) {
        const id = idOf(row, file);
        const needs = keptNeeds.get(id.slice(0, 15));
        if (needs !== undefined) leaveFor(object.objectApiName, 'holdsLeft', id, needs);
        else left.add(object.objectApiName, 'holdsLeft', id);
      }
    }
  }

  // ─── What goes with its parent, and what Undo couldn't bring back ───
  const goesAlong = new RecordKeySet();
  const deleted = (id: string): boolean => toDelete.has(id) && !kept.has(id);
  /**
   * Whether a record goes to the bin in this pass: deleted, or along with one
   * deleted — of an object not picked, a record along is not among those
   * deleted, and what hangs from it goes with it all the same.
   */
  const goes = (id: string): boolean => deleted(id) || goesAlong.has(id);
  /**
   * Per object not picked, the records along whose object a removal sets back
   * to Draft: an order past Draft would keep the parent it goes with.
   */
  const draftAlong = new Map<string, string[]>();
  /** By key, the record what goes along goes to the bin with: a record sent is its own. */
  const rootOf = new Map<string, string>();
  const root = (id: string): string => {
    const key = id.slice(0, 15);
    return rootOf.get(key) ?? key;
  };
  /** What Salesforce would keep in the bin for good, though it goes with its parent. */
  const stranded = new RecordKeySet();
  const parentsFirst = emailsBeforeTheirTasks([...objects].reverse());
  const beforeParent: RewindPlan['beforeParent'] = [];
  const along: RewindPlan['along'] = [];
  // The relations of the contacts that go with their account the checkpoint
  // does not hold, or whose contacts it does not hold: by contact, the
  // account it goes to the bin with.
  const outsideRelations = await outsideRelationsIn(
    rowsOf(classFileOf(freshDir, ACCOUNT_CONTACT_RELATION, 'relationsOutside')),
  );
  const outsideById = new Map(outsideRelations.map((read) => [read.id.slice(0, 15), read]));
  const relationIn = (row: OrgRow): ContactRelation | undefined =>
    outsideById.get(String(row.Id).slice(0, 15)) ?? relationOf(row);
  const outsideOwn = new Map(
    outsideRelations.flatMap(({ contact, own }) =>
      own !== undefined && goes(own) ? [[contact, own] as const] : [],
    ),
  );
  /**
   * Whether a relation is sent on its own before the accounts, told by what
   * becomes of its contact: of the contacts that go, `accounts` names each's own.
   */
  const relationFirst = (
    relation: ContactRelation,
    accounts: ReadonlyMap<string, string>,
  ): boolean => {
    const { contact } = relation;
    const outside = outsideOwn.get(contact);
    if (outside !== undefined)
      return relationSentFirst(relation, { own: outside, along: true }, goes);
    const going = goes(contact)
      ? { own: accounts.get(contact), along: goesAlong.has(contact) }
      : undefined;
    return relationSentFirst(relation, going, goes);
  };
  /**
   * Of the contacts made or brought back since that this pass leaves, by
   * key, the account each names: read once the contacts are planned, as the
   * relations below them come next.
   */
  const stayingContacts = async (): Promise<Map<string, string>> => {
    const made = new RecordKeySet();
    for (const cls of DELETED) {
      const file = classFileOf(freshDir, CONTACT, cls);
      for await (const row of rowsOf(file)) made.add(idOf(row, file));
    }
    const accounts = new Map<string, string>();
    if (made.size === 0) return accounts;
    for await (const row of rowsOf(liveSpoolOf(freshDir, CONTACT))) {
      const id = typeof row.Id === 'string' ? row.Id : '';
      if (!made.has(id) || deleted(id) || goesAlong.has(id)) continue;
      const account = row.AccountId;
      if (typeof account === 'string' && RECORD_ID.test(account)) {
        accounts.set(id.slice(0, 15), account.slice(0, 15));
      }
    }
    return accounts;
  };
  for (const object of parentsFirst) {
    stopped();
    const name = object.objectApiName;
    const file = liveSpoolOf(freshDir, name);
    const pointing = new ClassLines(beforeParentFileOf(dir, name));
    const going = new ClassLines(alongFileOf(dir, name));
    let sentBefore = 0;
    let goingAlong = 0;
    const notPicked = limits !== undefined && !isPicked(name);
    const contacts = name === ACCOUNT_CONTACT_RELATION ? await stayingContacts() : undefined;
    /** Of the contacts this pass deletes or takes along, by key, the account each names. */
    const contactsGoing =
      name === ACCOUNT_CONTACT_RELATION
        ? await contactAccountsOf(freshDir, (id) => goes(id))
        : undefined;
    const sentFirst = (row: OrgRow): boolean => {
      if (contactsGoing === undefined) return false;
      const relation = relationIn(row);
      return relation !== undefined && relationFirst(relation, contactsGoing);
    };
    for await (const row of rowsOf(file)) {
      const id = typeof row.Id === 'string' ? row.Id : '';
      if (!deleted(id)) {
        // A record of an object not picked made since under a record this
        // pass deletes goes with it, once that was accepted, and comes back
        // with it: told as one of those picked that goes along is, or the
        // rewind of contacts alone said 1,001 deleted where their 1,000
        // relations had gone with them, and its undo 1,001 brought back.
        if (notPicked && alongUnpicked.has(id)) {
          const carriers = cascadeOf(object, row).filter(goes);
          const first = sentFirst(row);
          if (carriers.length === 0 && !first) continue;
          const carrier = first ? '' : root(carriers[0]);
          const lost =
            first ||
            carriers.some((parent) => stranded.has(parent)) ||
            restrictOf(object, row).some((pointed) => goes(pointed) && root(pointed) !== carrier);
          if (lost) {
            // Salesforce would no longer bring it back with its parent: sent
            // on its own before the records it points at, as a record picked
            // is, once that Undo couldn't bring it back was accepted. Left
            // uncounted, it went to the bin with its parent, and an undo
            // brought the parent back without it, unsaid.
            stranded.add(id);
            if (input.acceptNoUndo) {
              toDelete.add(id, (order.get(name) ?? 0) + 1);
              countsOf(name).undoCannot++;
              const parents = [...carriers, ...restrictOf(object, row).filter(goes)];
              if (parents.length > 0) {
                await pointing.add({ Id: id, parents });
                sentBefore++;
              }
            } else {
              kept.add(id, LEFT_FLAG.beforeParentNotAccepted);
              left.add(name, 'beforeParentNotAccepted', id);
            }
            continue;
          }
          goesAlong.add(id);
          rootOf.set(id.slice(0, 15), carrier);
          countsOf(name).withParentDeleted++;
          await going.add({ Id: id, parent: carrier });
          goingAlong++;
          if (setBackToDraftOf([name]).length > 0) {
            draftAlong.set(name, [...(draftAlong.get(name) ?? []), id]);
          }
        }
        continue;
      }
      // As the removal tells a record that goes with its parent from one
      // that keeps it: created since T1, unchanged since Tr — or last changed
      // by a write of the rewind, which left the date it holds: a record
      // that came back with a carrier the first pass brought back is dated by
      // that undelete, and goes back to the bin with it. Sent on its own
      // before it, Salesforce would keep it in the bin for good.
      // A parent of an object not picked that goes with its own carries it
      // too: left out, a product picked under a deal not picked, the deal
      // going with its account, was sent on its own before it, and kept in
      // the bin for good once the account went after it.
      const carriers = cascadeOf(object, row).filter(goes);
      // A contact's relation to its own account, the direct one, goes with
      // the contact whatever its dates: brought back from the recycle bin
      // with it since the checkpoint, older than T1, it was sent on its own
      // before it, which Salesforce refuses, and Undo couldn't bring it back.
      // So does the task of an email with the email.
      const email = name === TASK ? emailOf.get(id.slice(0, 15)) : undefined;
      const along =
        carriers.length > 0 &&
        (dateMs(row.CreatedDate) >= t1 ||
          (email !== undefined && goes(email)) ||
          (contactsGoing !== undefined && directOf(row, contactsGoing))) &&
        unchangedSince(row);
      if (along) {
        // But one that points, through a lookup that restricts the delete, at
        // a record going to the bin after it, or hangs from one that does:
        // Salesforce would no longer bring it back with its parent, in any
        // order (probed live: an opportunity whose price book went after its
        // account, a line whose price entry did). Sent, it is named, Undo
        // tries it and says so. What goes with the same record goes with it.
        // And a contact's relation to another account, which the org refuses
        // the contact's own for, or which no undelete brings back.
        const carrier = root(carriers[0]);
        const lost =
          carriers.some((parent) => stranded.has(parent)) ||
          restrictOf(object, row).some((pointed) => goes(pointed) && root(pointed) !== carrier) ||
          sentFirst(row);
        if (!lost) {
          goesAlong.add(id);
          rootOf.set(id.slice(0, 15), carrier);
          countsOf(name).withParentDeleted++;
          await going.add({ Id: id, parent: carrier });
          goingAlong++;
          continue;
        }
        stranded.add(id);
      }
      // Of an object Salesforce undeletes on its own, a record deleted alone
      // comes back alone — unless a record it points at that this pass
      // deletes goes after it, and the org then keeps it in the bin for
      // good. One made while the checkpoint was taken, or brought back
      // since, is such a record: the removal would keep its parent for it,
      // so it cannot go with it. So is one whose lookup restricts that
      // record's delete: the org refuses the record's delete while it lives.
      const parents = [...cascadeOf(object, row), ...restrictOf(object, row)].filter(goes);
      // A contact's relation to its own account, the direct one, goes only
      // with the contact: "to remove a direct relationship between a contact
      // and an account, change the contact's primary account or delete the
      // contact" (Salesforce Help). That of a contact this pass leaves stays
      // with it, never sent. Counted among what Undo couldn't bring back, the
      // relations of two contacts a run made, kept for what outside the
      // checkpoint hung from them, refused the rewind of every other record
      // of the run, live.
      if (parents.length === 0 && contacts !== undefined && directOf(row, contacts)) {
        kept.add(id, LEFT_FLAG.contactKept);
        if (limits !== undefined && !isPicked(CONTACT)) {
          leaveFor(name, 'contactKept', id, CONTACT);
        } else left.add(name, 'contactKept', id);
        continue;
      }
      // A relation of an email goes only with the email: Salesforce refuses its
      // delete while the email is there. That of an email this pass leaves
      // stays with it, for what keeps the email.
      if (name === EMAIL_RELATION && kept.has(row.EmailMessageId)) {
        kept.add(id, LEFT_FLAG.holdsLeft);
        const needs = keptNeeds.get(String(row.EmailMessageId).slice(0, 15));
        if (needs !== undefined) leaveFor(name, 'holdsLeft', id, needs);
        else left.add(name, 'holdsLeft', id);
        continue;
      }
      if (object.undeletable && parents.length === 0) continue;
      const reason = parents.length > 0 ? 'beforeParentNotAccepted' : 'noUndoNotAccepted';
      if (input.acceptNoUndo) {
        countsOf(name).undoCannot++;
        if (parents.length > 0) {
          await pointing.add({ Id: id, parents });
          sentBefore++;
        }
      } else {
        kept.add(id, LEFT_FLAG[reason]);
        left.add(name, reason, id);
      }
    }
    await pointing.flush();
    if (sentBefore > 0) {
      beforeParent.push({ objectApiName: name, count: sentBefore, file: pointing.file });
    }
    await going.flush();
    if (goingAlong > 0) along.push({ objectApiName: name, count: goingAlong, file: going.file });
  }
  const outsideAlong = new ClassLines(outsideAlongFileOf(dir));
  for (const { objectApiName } of objects) {
    const parents = rowsOf(classFileOf(freshDir, objectApiName, 'outsideParents'));
    for await (const going of outsideGoing(parents, goes, root))
      await outsideAlong.add({ ...going });
  }
  await outsideAlong.flush();

  // ─── The relations the checkpoint does not hold that hold an account ───
  /** Of {@link outsideRelations}, those deleted on their own, before every account. */
  const outsideFirst: string[] = [];
  if (!order.has(ACCOUNT_CONTACT_RELATION) && outsideRelations.length > 0) {
    const contactsGoing = await contactAccountsOf(freshDir, goes);
    const pointing = new ClassLines(beforeParentFileOf(dir, ACCOUNT_CONTACT_RELATION));
    for (const relation of outsideRelations) {
      if (!relationFirst(relation, contactsGoing)) continue;
      const { id } = relation;
      if (!input.acceptNoUndo) {
        left.add(ACCOUNT_CONTACT_RELATION, 'beforeParentNotAccepted', id);
        continue;
      }
      outsideFirst.push(id);
      const own = contactsGoing.get(relation.contact) ?? outsideOwn.get(relation.contact);
      const parents = [own, relation.account].filter(
        (parent): parent is string => parent !== undefined && goes(parent),
      );
      await pointing.add({ Id: id, parents: parents.length > 0 ? parents : [relation.account] });
    }
    await pointing.flush();
    if (outsideFirst.length > 0) {
      beforeParent.push({
        objectApiName: ACCOUNT_CONTACT_RELATION,
        count: outsideFirst.length,
        file: pointing.file,
      });
    }
  }

  // ─── What the removal is handed, and the records its deletes hold ───
  const writer = new IdSpoolWriter(`${dir}/deletes`);
  for (const id of outsideFirst) await writer.add(ACCOUNT_CONTACT_RELATION, id);
  const toDraftWriter = new IdSpoolWriter(`${dir}/along-to-draft`);
  const stamps: Record<string, string> = {};
  /** The parents of what this pass deletes; flags: the deleting object's place, plus one. */
  const holdersNow = new RecordKeySet();
  let found = 0;
  for (const object of objects) {
    stopped();
    const name = object.objectApiName;
    const file = liveSpoolOf(freshDir, name);
    for (const id of draftAlong.get(name) ?? []) await toDraftWriter.add(name, id);
    let sent = 0;
    for await (const row of rowsOf(file)) {
      const id = typeof row.Id === 'string' ? row.Id : '';
      if (!toDelete.has(id)) continue;
      found++;
      if (kept.has(id)) continue;
      for (const parent of cascadeOf(object, row)) {
        if (!holdersNow.has(parent)) holdersNow.add(parent, (order.get(name) ?? 0) + 1);
      }
      if (goesAlong.has(id)) {
        if (setBackToDraftOf([name]).length > 0) await toDraftWriter.add(name, id);
        continue;
      }
      await writer.add(name, id);
      sent++;
      // What the rewind's own users changed after Tr is its own doing: the
      // removal is told, as it is told what an earlier removal left.
      if (pass === 2 && ownChange(row) && typeof row.LastModifiedDate === 'string') {
        stamps[id] = row.LastModifiedDate;
      }
    }
    countsOf(name).deleted = sent;
  }
  // Every record a class names to delete is in the reads it was told from:
  // one missing would be neither sent nor kept, and said nowhere.
  if (found !== toDelete.size) {
    throw new Error("The fresh diff's reads do not hold every record its classes name to delete.");
  }
  const deletes = await SpooledRunRecords.of(writer);
  const alongToDraft = await SpooledRunRecords.of(toDraftWriter);

  // ─── The parents of what the second pass deletes ───
  const holdersNext = new RecordKeySet();
  if (pass === 1 && comesBack.size > 0) {
    for (const object of objects) {
      for await (const row of rowsOf(deletedSpoolOf(freshDir, object.objectApiName))) {
        if (!comesBack.has(row.Id)) continue;
        for (const parent of cascadeOf(object, row)) holdersNext.add(parent);
      }
    }
  }

  // ─── The rows of custom settings whose key a live row holds ───
  const waiting = new Map<string, RecordKeySet>();
  for (const object of objects) {
    const held = await keyTakenOf(object, freshDir, dir, ['inBin', 'deletedWhileTaken']);
    if (held.size === 0) continue;
    waiting.set(object.objectApiName, held);
    const tally = countsOf(object.objectApiName);
    tally.broughtBack -= held.size;
    tally.keyTaken = held.size;
    for (const cls of ['inBin', 'deletedWhileTaken'] as const) {
      const file = classFileOf(dir, object.objectApiName, cls);
      for await (const row of rowsOf(file)) {
        const id = idOf(row, file);
        if (held.has(id)) left.add(object.objectApiName, 'keyTaken', id);
      }
    }
  }

  // ─── What is given back before the deletions, and after ───
  const first = new IdSpoolWriter(`${dir}/giveBackFirst`);
  const last = new IdSpoolWriter(`${dir}/giveBackAfter`);
  const heldBy: Array<{ objectApiName: string; by: string[] }> = [];
  for (const object of objects) {
    stopped();
    const name = object.objectApiName;
    const file = classFileOf(dir, name, 'giveBack');
    // A record that waits for its children, but is itself a child of a
    // record this pass deletes, is given back before as well, and again after.
    let waits = false;
    for await (const row of rowsOf(file)) {
      if (holdersNow.has(row.Id)) {
        waits = true;
        break;
      }
    }
    const childOfDeleted = new RecordKeySet();
    if (waits) {
      for await (const row of rowsOf(liveSpoolOf(freshDir, name))) {
        if (holdersNow.has(row.Id) && cascadeOf(object, row).some(deleted)) {
          childOfDeleted.add(String(row.Id));
        }
      }
    }
    const tally = countsOf(name);
    const by = new Set<string>();
    const keyTaken = waiting.get(name);
    for await (const row of rowsOf(file)) {
      const id = idOf(row, file);
      // Still in the bin: given its values by the pass that brings it back.
      if (keyTaken?.has(id) === true) continue;
      const holder = holdersNow.flagsOf(id);
      const child = childOfDeleted.has(id);
      if (holder > 0) {
        await last.add(name, id);
        tally.givenBackAfter++;
        by.add(objects[holder - 1].objectApiName);
        if (!child) continue;
      } else if (!child && holdersNext.has(id)) {
        tally.givenBackNextPass++;
        continue;
      }
      await first.add(name, id);
      tally.givenBackFirst++;
    }
    if (by.size > 0) heldBy.push({ objectApiName: name, by: [...by] });
  }

  // ─── What is brought back, and made again, parents first ───
  const back = new IdSpoolWriter(`${dir}/bringBack`);
  const made = new IdSpoolWriter(`${dir}/recreate`);
  for (const object of parentsFirst) {
    const keyTaken = waiting.get(object.objectApiName);
    for (const cls of ['carrier', 'inBin', 'deletedWhileTaken'] as const) {
      const file = classFileOf(dir, object.objectApiName, cls);
      for await (const row of rowsOf(file)) {
        const id = idOf(row, file);
        if (keyTaken?.has(id) !== true) await back.add(object.objectApiName, id);
      }
    }
    const file = classFileOf(dir, object.objectApiName, 'toRecreate');
    for await (const row of rowsOf(file)) await made.add(object.objectApiName, idOf(row, file));
  }

  // ─── The links between files and records ───
  // What the first pass brought back or made again: a link of it that the
  // org did not bring back with it is inserted again by the second.
  const earlier = new RecordKeySet();
  if (pass === 2) {
    for (const object of objects) {
      for (const cls of [
        'inBin',
        'withParent',
        'deletedWhileTaken',
        'carrier',
        'toRecreate',
      ] as const) {
        const file = classFileOf(confirmedDir, object.objectApiName, cls);
        for await (const row of rowsOf(file)) earlier.add(idOf(row, file));
      }
    }
  }
  // A checkpoint taken before files were held rewinds as it did then: no
  // link is written on its own, whatever its folders hold; nor does a rewind
  // that leaves its files out.
  const linked =
    checkpoint.files === undefined || !isPicked(FILE_OBJECT)
      ? noLinks(dir)
      : await planLinks({
          confirmedDir,
          freshDir,
          dir,
          pass,
          deleted: (id) => RECORD_ID.test(id) && deleted(id),
          earlier: (id) =>
            RECORD_ID.test(id) &&
            (earlier.has(id) || earlier.has(input.recreated?.originalOf(id.slice(0, 15)) ?? id)),
          left,
        });
  // A file kept for what it is shared with outside the checkpoint: its links
  // to the records the checkpoint holds go, and the file stays.
  const unlinkFrom = new IdSpoolWriter(`${dir}/unlinkFrom`);
  for (const cls of DELETED) {
    const file = classFileOf(dir, FILE_OBJECT, cls);
    for await (const row of rowsOf(file)) {
      const id = idOf(row, file);
      if ((kept.flagsOf(id) & LEFT_FLAG.outsideNotAccepted) !== 0) {
        await unlinkFrom.add(FILE_OBJECT, id);
      }
    }
  }

  const removalStamps = { ...input.removalStamps, ...stamps };
  const hasStamps = Object.keys(removalStamps).length > 0;
  const planObjects = objects.map(({ objectApiName }) => countsOf(objectApiName)).filter(planned);
  if (outsideFirst.length > 0) {
    planObjects.unshift({
      ...emptyCounts(ACCOUNT_CONTACT_RELATION),
      outside: true,
      deleted: outsideFirst.length,
      undoCannot: outsideFirst.length,
    });
  }
  return {
    pass,
    dir,
    deletes,
    removal: {
      runStartedAt: new Date(t1),
      runEndedAt: new Date(before),
      includeChanged: false,
      ...(hasStamps ? { removalStamps } : {}),
      ...(input.removalSpans && input.removalSpans.length > 0
        ? { removalSpans: [...input.removalSpans] }
        : {}),
    },
    bringBack: await back.finish(),
    carriers,
    goesAlong,
    // Children first, as the removal deletes them.
    along: along.reverse(),
    outsideAlong: outsideAlong.file,
    alongToDraft,
    recreate: await made.finish(),
    giveBack: { beforeDeletes: await first.finish(), afterDeletes: await last.finish(), heldBy },
    restore: {
      changedAfter: input.readAt,
      ownWriters: [...input.ownWriters],
      includeChanged: false,
      ...(hasStamps ? { stamps: removalStamps } : {}),
    },
    objects: planObjects,
    undoCannot: planObjects
      .filter((object) => object.undoCannot > 0)
      .map(({ objectApiName, undoCannot }) => ({ objectApiName, count: undoCannot })),
    // Children first, as the removal deletes them.
    beforeParent: beforeParent.reverse(),
    left: left.all(order),
    links: { ...linked, unlinkFrom: await unlinkFrom.finish() },
    ...(limits !== undefined
      ? {
          limited: {
            objects: objects.map(({ objectApiName }) => objectApiName).filter(isPicked),
            needs: [...needed]
              .sort(([a], [b]) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
              .map(([objectApiName, records]) => ({ objectApiName, records: records.size })),
            why,
            leftFields: { file: leftFieldLines.file, count: leftFieldCount },
          },
        }
      : {}),
  };
}

/**
 * The diff of the objects `picked` alone: what an estimate of a rewind of
 * them counts it writes, the emails it sends, and what it cannot take back.
 * Its links between files and records are left out with the files. The
 * whole diff, every object, when none is picked.
 */
export function diffOfPicked<
  T extends Pick<RewindDiff, 'objects' | 'undoCannot' | 'unread'> &
    Partial<Pick<RewindDiff, 'withParentDeleted' | 'unseen' | 'files'>>,
>(diff: T, picked: ReadonlySet<string> | undefined): T {
  if (picked === undefined) return diff;
  const of = <E extends { objectApiName: string }>(entries: readonly E[]): E[] =>
    entries.filter((entry) => picked.has(entry.objectApiName));
  const { files, ...rest } = diff;
  return {
    ...rest,
    objects: of(diff.objects),
    undoCannot: of(diff.undoCannot),
    unread: of(diff.unread),
    ...(diff.withParentDeleted ? { withParentDeleted: of(diff.withParentDeleted) } : {}),
    ...(diff.unseen ? { unseen: of(diff.unseen) } : {}),
    ...(files !== undefined && picked.has(FILE_OBJECT) ? { files } : {}),
  } as T;
}

/** Rows of the snapshot a plan's read of it takes at a time. */
const HELD_ROWS_PER_BATCH = 200;

/**
 * The snapshot's rows of the records named, a chunk of the snapshot at a
 * time, read from the checkpoint's folder on this machine: what a plan
 * limited to some objects reads the lookups of (`RewindPlanInput.heldRows`).
 */
export function snapshotRowsOf(
  checkpoint: Pick<OrgCheckpoint, 'snapshotId'>,
  folder: CheckpointFolder,
): NonNullable<RewindPlanInput['heldRows']> {
  return async function* (objectApiName, ids) {
    if (ids.length === 0) return;
    const index = await SnapshotIndex.read(folder, checkpoint.snapshotId, objectApiName);
    for (let at = 0; at < ids.length; at += SNAPSHOT_CHUNK_IDS) {
      const batches = await index
        .chunk(ids.slice(at, at + SNAPSHOT_CHUNK_IDS))
        .batches(checkpoint.snapshotId, objectApiName, HELD_ROWS_PER_BATCH);
      for await (const batch of batches ?? []) yield* batch;
    }
  };
}

// ─── The plan of a selection, as the page is told it ─────────────────────────

/** The reasons a plan leaves a record picked for that the page names, as the shared contract words them. */
const SELECTION_LEFT: ReadonlySet<RewindPlanLeftReason> = new Set<RewindSelectionLeftReason>([
  'needsUnpickedParent',
  'heldByUnpicked',
  'outsideNotAccepted',
  'holdsLeft',
  'contactKept',
  'keyTaken',
]);

/** Records of `objectApiName` a plan's class file names that are given back changed since: its lines that name fields. */
async function changedGivenBack(dir: string, objectApiName: string): Promise<number> {
  let count = 0;
  for await (const row of rowsOf(classFileOf(dir, objectApiName, 'giveBack'))) {
    if (Array.isArray(row.fields)) count++;
  }
  return count;
}

/**
 * What a first pass limited to some objects sets out to do and leaves, as the
 * page is told it (`RewindSelectionPlan`): the plan's own counts — what the
 * removal is handed, what goes with a parent it deletes, and what the second
 * pass deletes again; what is given back changed since; what is brought back
 * on its own or with its parent; what is made again —, its records left for
 * what the selection leaves, the objects to add, and what Undo couldn't bring
 * back of what it deletes.
 */
export async function selectionPlanOf(plan: RewindPlan): Promise<RewindSelectionPlan> {
  const picked = new Set(
    plan.limited?.objects ??
      plan.objects.filter((o) => o.outside !== true).map((o) => o.objectApiName),
  );
  const acts: RewindSelectionAct[] = [];
  for (const object of plan.objects) {
    const act: RewindSelectionAct = {
      objectApiName: object.objectApiName,
      picked: picked.has(object.objectApiName),
      toDelete:
        object.deleted + object.withParentDeleted + object.nextPassDeleted - (object.carriers ?? 0),
      ...(object.withParentDeleted > 0 ? { withParent: object.withParentDeleted } : {}),
      toGiveBack: await changedGivenBack(plan.dir, object.objectApiName),
      toBringBack: object.broughtBack + object.backWithParent,
      toRecreate: object.recreated,
    };
    if (act.toDelete + act.toGiveBack + act.toBringBack + act.toRecreate > 0) acts.push(act);
  }
  const left = new Map<string, RewindSelectionPlan['left'][number]>();
  for (const entry of plan.left) {
    if (!picked.has(entry.objectApiName) || !SELECTION_LEFT.has(entry.reason)) continue;
    const at = `${entry.objectApiName}\u0000${entry.reason}`;
    const held = left.get(at);
    if (held) held.count += entry.count;
    else {
      left.set(at, {
        objectApiName: entry.objectApiName,
        reason: entry.reason as RewindSelectionLeftReason,
        count: entry.count,
      });
    }
  }
  const undoCannot: RewindUndoCannot[] = plan.undoCannot.flatMap(({ objectApiName, count }) => {
    const before = plan.beforeParent.find((entry) => entry.objectApiName === objectApiName);
    const first = count - (before?.count ?? 0);
    return [
      ...(first > 0 ? [{ objectApiName, count: first }] : []),
      ...(before !== undefined && before.count > 0
        ? [{ objectApiName, count: before.count, reason: 'deletedBeforeParent' as const }]
        : []),
    ];
  });
  return {
    objects: [...picked],
    acts,
    left: [...left.values()],
    needs: plan.limited?.needs ?? [],
    undoCannot,
  };
}

/** What the plan of a selection is made from: a preview's folder on this machine, and what was picked. */
export interface SelectionPlanInput {
  checkpoint: RewindPlanInput['checkpoint'];
  /** The preview's folder, which the plan reads both diffs from: the rewind that follows confirms it. */
  previewDir: string;
  /** Tr of the preview: when it read the org. */
  readAt: string;
  /** The objects picked; absent, every object, as a rewind of them all plans it. */
  objects?: ReadonlySet<string>;
  /** As the rewind is asked it: without it, a record whose deletion takes such records along is left. */
  acceptOutside: boolean;
  heldRows?: RewindPlanInput['heldRows'];
  signal?: AbortSignal;
}

/**
 * The plan of a rewind limited to `objects` — of every object, none given —,
 * made on this machine from the
 * preview's folder by the rewind's own plan, the org not read: what the
 * rewind that follows acts on, while the org has not moved since the preview.
 * Undo's limits and new Ids are planned as accepted, and said
 * (`undoCannot`, `toRecreate`), as the rewind refuses them unaccepted. The
 * plan's folder is made beside the preview's reads and removed once the plan
 * is told.
 */
export async function planSelection(input: SelectionPlanInput): Promise<RewindSelectionPlan> {
  const dir = join(input.previewDir, `selection-${randomBytes(4).toString('hex')}`);
  try {
    const plan = await rewindPlan({
      checkpoint: input.checkpoint,
      pass: 1,
      confirmedDir: input.previewDir,
      freshDir: input.previewDir,
      readAt: input.readAt,
      ownWriters: [],
      acceptOutside: input.acceptOutside,
      acceptNoUndo: true,
      acceptRecreate: true,
      ...(input.objects ? { objects: input.objects } : {}),
      ...(input.heldRows ? { heldRows: input.heldRows } : {}),
      dir,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    return await selectionPlanOf(plan);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The contact and the account a relation between the two names, by key. */
function relationOf(row: OrgRow): ContactRelation | undefined {
  const { ContactId: contact, AccountId: account } = row;
  return typeof contact === 'string' && typeof account === 'string'
    ? { contact: contact.slice(0, 15), account: account.slice(0, 15) }
    : undefined;
}

/**
 * Whether `row`, a relation between a contact and an account, is the direct
 * one of a contact of `contacts` — by key, the account each names: the
 * relation to that very account. A contact holds one relation to each
 * account, so the pair tells it, as `IsDirect` would, without reading it.
 */
function directOf(row: OrgRow, contacts: ReadonlyMap<string, string>): boolean {
  const { ContactId: contactId, AccountId: accountId } = row;
  if (typeof contactId !== 'string' || typeof accountId !== 'string') return false;
  const account = contacts.get(contactId.slice(0, 15));
  return account !== undefined && account === accountId.slice(0, 15);
}

/**
 * The emails the fresh diff names to delete, by the key of the task each
 * names. None when the checkpoint holds no emails, or no tasks.
 */
async function emailsMadeSince(
  freshDir: string,
  order: ReadonlyMap<string, number>,
): Promise<ReadonlyMap<string, string>> {
  const made = new RecordKeySet();
  for (const cls of order.has(EMAIL_MESSAGE) && order.has(TASK) ? DELETED : []) {
    const file = classFileOf(freshDir, EMAIL_MESSAGE, cls);
    for await (const row of rowsOf(file)) made.add(idOf(row, file));
  }
  if (made.size === 0) return new Map();
  return emailOfEachTask(rowsOf(liveSpoolOf(freshDir, EMAIL_MESSAGE)), (id) => made.has(id));
}

/**
 * Of the contacts `keep` names, as the fresh diff read them live, by key, the
 * account each names: what tells a relation between a contact and an
 * account the direct one ({@link directOf}).
 */
async function contactAccountsOf(
  freshDir: string,
  keep: (id: string) => boolean,
): Promise<Map<string, string>> {
  const accounts = new Map<string, string>();
  for await (const row of rowsOf(liveSpoolOf(freshDir, CONTACT))) {
    if (typeof row.Id !== 'string' || !keep(row.Id)) continue;
    const account = row.AccountId;
    if (typeof account === 'string' && RECORD_ID.test(account)) {
      accounts.set(row.Id.slice(0, 15), account.slice(0, 15));
    }
  }
  return accounts;
}

/**
 * The relations between a contact and its own account, the direct ones, of
 * the contacts a pass deletes — of `toDelete`, not `kept` — that it would
 * delete too and that were last changed after `before`, each with who
 * changed it last, as the fresh diff read them. Nothing when the checkpoint
 * holds no such relations, or no contacts.
 */
async function* directChangedAfter(
  freshDir: string,
  order: ReadonlyMap<string, number>,
  toDelete: RecordKeySet,
  kept: RecordKeySet,
  before: number,
): AsyncGenerator<{ row: OrgRow; by: string | undefined }> {
  if (!order.has(ACCOUNT_CONTACT_RELATION) || !order.has(CONTACT)) return;
  const accounts = new Map<string, string>();
  for await (const row of rowsOf(liveSpoolOf(freshDir, CONTACT))) {
    if (!toDelete.has(row.Id) || kept.has(row.Id)) continue;
    const account = row.AccountId;
    if (typeof account === 'string' && RECORD_ID.test(account)) {
      accounts.set(String(row.Id).slice(0, 15), account.slice(0, 15));
    }
  }
  if (accounts.size === 0) return;
  for await (const row of rowsOf(liveSpoolOf(freshDir, ACCOUNT_CONTACT_RELATION))) {
    if (!toDelete.has(row.Id) || kept.has(row.Id) || !directOf(row, accounts)) continue;
    if (!(dateMs(row.LastModifiedDate) > before)) continue;
    const by = typeof row.LastModifiedById === 'string' ? row.LastModifiedById : undefined;
    yield { row, by };
  }
}

/**
 * Whether `row` was last changed after Tr — later than `before`, Tr's second
 * and on — by the rewind itself: as one of `owners`, or no later than what an
 * earlier removal of the rewind left on it.
 */
function isOwnChange(
  row: OrgRow,
  before: number,
  owners: ReadonlySet<string>,
  stampOf: ReadonlyMap<string, number>,
): boolean {
  const modified = dateMs(row.LastModifiedDate);
  if (!(modified > before)) return false;
  const id = typeof row.Id === 'string' ? row.Id : '';
  const by = typeof row.LastModifiedById === 'string' ? row.LastModifiedById : '';
  return modified <= (stampOf.get(id.slice(0, 15)) ?? Number.NaN) || owners.has(by.slice(0, 15));
}

/**
 * Who changed each record of an object after Tr, as the fresh diff read it,
 * live or deleted: the rewind's own users, or another, whose id is added to
 * `users`. A change no later than what an earlier removal of the rewind left
 * on the record is the rewind's own, whoever the org names.
 */
async function changedAfterOf(
  freshDir: string,
  objectApiName: string,
  before: number,
  owners: ReadonlySet<string>,
  stampOf: ReadonlyMap<string, number>,
  users: string[],
): Promise<ChangedAfter> {
  const changed: ChangedAfter = { own: new RecordKeySet(), other: new RecordKeySet() };
  for (const file of [
    liveSpoolOf(freshDir, objectApiName),
    deletedSpoolOf(freshDir, objectApiName),
  ]) {
    for await (const row of rowsOf(file)) {
      const modified = dateMs(row.LastModifiedDate);
      if (!(modified > before)) continue;
      const id = idOf(row, file);
      if (isOwnChange(row, before, owners, stampOf)) {
        changed.own.add(id);
        continue;
      }
      const by = typeof row.LastModifiedById === 'string' ? row.LastModifiedById : '';
      let at = users.indexOf(by);
      if (at < 0) {
        users.push(by);
        at = users.length - 1;
      }
      changed.other.add(id, at + 1);
    }
  }
  return changed;
}
