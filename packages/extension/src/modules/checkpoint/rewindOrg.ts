/**
 * A rewind: the org put back as it was at a checkpoint, whoever changed it
 * since — what was created since deleted, what was changed since given its
 * checkpoint values back, what was deleted since brought back from the
 * recycle bin with its Id — then read again, and what still differs named
 * with why.
 *
 * Nothing is read before the guard has said the org is no production org, is
 * the checkpoint's own and lets its user see and put back every record; and
 * nothing is written before the org's lock is held, for the rewind's whole
 * length (neither its journal nor its bricks take it), no SandForge run of
 * this machine writes to the org, the day's requests are enough, the emails
 * the writes make it send fit what it has left of each daily limit
 * (`rewindEmails.ts`), and the deletions Undo couldn't bring back and the
 * automation the writes fire were accepted — and, where the org delivers the
 * emails of what still runs or would not say whether it does, the emails too.
 * Each refusal names why, and writes nothing; once the org was read again,
 * every refusal of its gate is said at once, the first as its refusal, the
 * others beside it (`alsoRefused`). Asked to mute, the lease is
 * read back before the first write: a set it does not hold that leaves a
 * sender running unaccepted refuses the rewind there, the lease given back.
 *
 * **What it acts on.** Tr is read on the org's clock, then the org is read
 * again since the checkpoint (`rewindDiff`), and the first pass is planned
 * from what the user confirmed and what still differs (`rewindPlan`). A
 * command line that rewinds from the preview it just showed acts on that
 * preview, whose Tr it takes.
 *
 * **Object by object.** A user without View All Data and Modify All Data is
 * read object by object again, whoever took the checkpoint
 * (`rewindAccess.ts`): an object no longer held whole is not read, and is
 * left as it is; what another user deleted since stays in the recycle bin,
 * named; and records whose delete takes along records of objects the user
 * is not proven to see whole are deleted only once that is accepted
 * (`UNSEEN`): no read counts what goes with them. A preview read with more
 * than the user holds now is not acted on: it is read again. Of an object
 * held through what it hangs from, a record Salesforce answers is no longer
 * in the recycle bin is never made again: it may be another's deletion the
 * user does not see.
 *
 * **The order of one pass**, the order a Sync run's removal takes a run back
 * in (`removeSyncRun`): the removal of what is deleted reads its records, then
 * in its sweep, before its first delete, what was deleted since comes back,
 * parents first, and what was changed since gets its values back; then it
 * deletes, children first. What a record deleted by the pass held in place —
 * seen live, an opportunity's price book cannot change while it has products,
 * and its amount is theirs to add up — is given back once the pass's deletes
 * are through, and its refusal, when the org still refuses, says it waited for
 * them (`heldInPlaceReason`). Those records are named so in the journal before
 * the pass writes: their undo gives their values back before the records
 * that held them come back.
 *
 * - Made again: the records the recycle bin no longer gives back, which the
 *   snapshot holds, once what is brought back is back, parents first, 200 an
 *   insert, with the snapshot's values of the fields the org lets the user
 *   set on a new record, and new Ids. A lookup that named a record made again
 *   names its new Id: one made before it as it is made, one made after it —
 *   a record pointing at a record of its own object, as an account at its
 *   parent account — empty at first, filled in once that one is made. Each
 *   insert's records are named in the journal before it goes, by the Ids the
 *   checkpoint holds them by, and once it answered by the Ids the org gave
 *   them, beside the checkpoint (`Recreated`): its undo deletes them, and
 *   every read of the checkpoint from then on names them by their new Ids, so
 *   the give-back that follows points every lookup the checkpoint holds that
 *   named one at its new Id. A record the org refuses to make is named, in
 *   its words, and left gone. An order or a contract past Draft is made at
 *   the org's Draft status, then given its own once every record of the pass
 *   is made: the org refuses one made past Draft, and an order takes its
 *   products only as a draft.
 * - Brought back: a page of 2,000 ids at a time, the undelete's own batches
 *   of 200. Before each batch goes, the children the recycle bin holds of
 *   each of its records, through every relationship its object deletes
 *   along — but to an object the org does not query, or that keeps no
 *   recycle bin — and their children, as deep as the bin holds them, are
 *   named in the journal as coming back with it: named after the undelete, a stop
 *   between the two would lose them, and its undo would keep the parent they
 *   hang from. A person account's own contact is not named: it goes back to
 *   the bin with its account, never on its own. After the undelete, what it
 *   left on its records is read, whoever the org names their last modifier:
 *   the dates an undelete moves are the rewind's own doing, and the records
 *   that came back with a record were dated in the same second. What the org
 *   refused to bring back, and what was named to come back with it, is named
 *   in the journal once a read after the undelete found it still out of the
 *   org: its undo leaves it where it is.
 * - Carried: a carrier — a record the checkpoint does not hold, deleted since
 *   with records it holds — is brought back in batches of its own, named as
 *   such, and what comes back with it named beside the record it hangs from
 *   itself. What it took along of the checkpoint is given its values back,
 *   which moves it off the carrier; the second pass deletes the carrier, and
 *   what came back with it that no one changed since its undelete goes back
 *   to the bin with it — what of the checkpoint the org refused to give back
 *   too, named in its words, rather than the carrier be kept for it alive.
 * - No longer in the bin, though a read found it there: Salesforce still
 *   lists a record emptied from the recycle bin as deleted, `queryAll`
 *   reading it `IsDeleted = true` until the org deletes it for good — half
 *   an hour after `Database.emptyRecycleBin` still, a day after no longer, on
 *   a scratch org — and a GET of its Id answers as for one still in the bin:
 *   only the undelete's answer, "Entity is not in the recycle bin", tells
 *   it. A record so answered that the snapshot holds, but a file, is made
 *   again in the same pass, once making records again was accepted, with
 *   what was named as coming back with it that the snapshot holds too — an
 *   account's contacts — as if the preview had counted them to make again:
 *   journaled the same way, so a stop and a resume make none twice, and
 *   Undo deletes them. Not accepted, they are left, named with what lifts
 *   it; one the checkpoint cannot make again is gone for good.
 * - Given back: a chunk of 2,000 records a call, each chunk's values read
 *   from the snapshot by their offsets, the org's values read just before its
 *   writes. Only the fields the checkpoint compares and the org still has are
 *   read and written, and a person account's name, which the org computes,
 *   never. What each update writes over is kept in the journal before it
 *   goes. Of a record given back after the deletions, the values it held
 *   before the pass wrote anything are kept first: the deletions may change
 *   them before its give-back reads them, and Undo gives back the values kept
 *   first. An order past Draft that was Draft at the checkpoint gets its
 *   status back alone, first: its other fields stay locked until it is.
 *   What the pass brought back is given its values too, as it comes back
 *   with those it had when deleted: part of bringing it back, which the
 *   result counts there, its give-back counting what was changed since, as
 *   the preview does.
 * - Deleted: the records spooled to disk, handed to `removeRunRecords`, named
 *   in the journal before, and what it left named once it answered. A call
 *   the org's automation refuses for a Salesforce limit goes again in
 *   smaller calls, within half of what the requests the org had left leave
 *   past the rewind's own (`splitAllowanceOf`), both passes together.
 * - Files, of a checkpoint that holds them: a file (`ContentDocument`) is a
 *   record, deleted, brought back and given its fields back as one, never
 *   made again; its links come and go with it and with the record they tie
 *   it to, under the same Ids, in any order (P-A1, P-A5). A file to delete
 *   is a record of the removal's: a link from it holds no record it is
 *   linked to — the PDF an org generates as an order is activated kept the
 *   order, as a removal found live. Once the deletions and
 *   the give-back are through, the links that neither brings back are
 *   written on their own (`fileLinksWrite.ts`): one added since removed, one
 *   of the checkpoint removed since inserted again, one whose sharing changed
 *   given it back, each named in the journal before it goes.
 *
 * Bringing a file back from the recycle bin takes file storage again, which
 * the bin took none of (P-A8): a rewind that brings back more than the org has
 * left is refused before it writes (`FILE_STORAGE`).
 *
 * **The second pass** runs once the first wrote anything: the org read again,
 * the pass planned from what the first left and from what the rewind's own
 * users — the one it writes as, the org's Automated Process — made after Tr,
 * with what every earlier write of the rewind left on records, so that its
 * own writes never read as someone's change since Tr. The read after the last
 * pass that wrote is the verify.
 *
 * **The verify** names each record that still differs, by object and reason:
 * gone for good — a file, whose body the checkpoint does not hold, or a
 * record deleted while it was taken —; changed during the rewind by another user (the rewind is
 * then unstable); changed since the preview; kept by your automation — last
 * changed after Tr by the rewind's own users —; kept as the rewind had to,
 * among them a record to delete that records it does not delete hang from,
 * a lead converted since, which Salesforce cannot unconvert, a contract
 * activated since, which it will not set back to Draft, a record deleted
 * with one created since that Salesforce does not undelete on its own, and
 * one deleted with its parent of an object the checkpoint does not hold,
 * which each come back with that one only; refused, in the org's words. A record deleted while the checkpoint was taken and
 * brought back by the rewind reads, live and not in the snapshot, as
 * unexplained: it is the rewind's own, and never named.
 *
 * **A rewind of some objects** (`objects`) reads every object, as its plan
 * needs the classes of their parents and children (`rewindPlan`), and writes
 * the objects picked alone, with what rewinding them brings about: children
 * of an object not picked created since that come back with a parent it
 * brings back, which its second pass deletes again. A lookup its plan leaves,
 * as it names a record the rewind leaves deleted, is neither given back nor
 * set on a record made again. The verify compares the objects picked alone,
 * what the plan left of them named with the object to add; what still
 * differs in the others is counted (`RewindResult.scope`), never among what
 * still differs, and never makes the rewind partial. Its line in the ledger
 * names the objects it was limited to.
 *
 * **Stop** reaches every phase: between two pages, two batches, two chunks,
 * two phases and two passes. A rewind stopped part way, or killed, leaves its
 * journal open: the next rewind of the checkpoint takes it up, reads the org
 * again and acts on what still differs, so nothing the journal says was done
 * is sent again, and its undo reaches the org as it was before the first
 * pass; one whose work the fresh read finds done is taken up only to end it.
 * Once through, the journal ends, and the checkpoint's last rewind says when,
 * and until when Undo can bring back what it deleted; what Undo couldn't
 * bring back is counted from the journal, every pass of it. The journals of
 * the org's earlier rewinds, which Undo no longer reaches, are deleted then,
 * each named in the result (`removeEarlierJournals`). A rewind that finds
 * nothing to write keeps no journal, and sends the org no more than the
 * guard, the day's limits and its one read.
 */

import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import * as z from 'zod';
import {
  BYTES_PER_MB,
  blindedBy,
  firedOnRemovalStepsOf,
  removalStepsWrites,
  type ForgeAutomationWrite,
  type MutedAutomation,
  type MutePlan,
  type CheckpointRefusal,
  type CheckpointRefusalCode,
  type ForgeRemovalSpan,
  type ForgeRemovalSteps,
  type ForgeTargetAutomation,
  type ForgeUndoObjectResult,
  type OrgCheckpoint,
  type OrgTypeAndEdition,
  recordWriteHeaders,
  type RewindDiff,
  type RewindFilesResult,
  type RewindResidual,
  type RewindResidualReason,
  type RewindRecreatedObject,
  type RewindResult,
  type RewindScope,
  type RewindStatus,
  type RewindUndoCannot,
  type SyncRestoreObjectResult,
  type SyncUndeleteObjectResult,
} from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { mayPassByTheNextRun } from '../../core/common/passingFailure.js';
import {
  limitSplitting,
  splitAllowanceOf,
  type LimitSplitting,
} from '../../core/common/governorLimit.js';
import { OrgClock } from '../../core/common/orgClock.js';
import {
  STATUS_LIFECYCLES,
  draftStartOf,
  isPersonAccountRow,
  statusCategories,
  type StatusCategories,
} from '../../core/common/platformRecords.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import {
  isMuteRefusedError,
  muteLeaseRequests,
  mutePartOf,
  planMute,
  type HeldMute,
  type RunMute,
} from '../forge/AutomationMuteLease.js';
import { countedStorageBytes } from '../forge/ForgeRunGate.js';
import { deliverabilityPartOf, type DeliverabilityGate } from '../forge/ForgeRunGate.js';
import { readEmailDeliverability } from '../forge/targetDeliverability.js';
import { readColumnsApart } from '../../core/common/wideRead.js';
import { withArchivedActivities } from '../dataops/archivedActivities.js';
import { idLists, RECORDS_PER_CALL, workedObjects } from '../dataops/RecordRemoval.js';
import {
  leadingReason,
  removalOrg,
  removeRunRecords,
  type RemovalOrg,
  type RunRecords,
  type RunRemovalOptions,
  type RunRemovalOutcome,
} from '../forge/ForgeRunRemoval.js';
import { addHeldByRefused } from '../forge/heldByRefusals.js';
import { orgDateTime } from '../sync/SyncDelta.js';
import {
  restoreOverwrites,
  type BackupReader,
  type SyncRestoreInput,
  type SyncRestoreOutcome,
} from '../sync/SyncRunRestore.js';
import {
  undeleteRunDeletions,
  type SyncUndeleteOutcome,
  type UndeleteCall,
} from '../sync/SyncRunUndelete.js';
import {
  PERSON_ACCOUNT_FLAG,
  checkpointDescribeSchema,
  comparedFields,
  insertFieldsFrom,
  rowToWriteBack,
  type InsertFields,
} from './checkpointFields.js';
import {
  anchorOf,
  fileLinkChangedLineSchema,
  fileLinkClassFileOf,
  fileLinkLineSchema,
  heldFileDocuments,
  heldPrefixesOf,
  FILE_IDS_PER_READ,
  FILE_LINK_COLUMNS,
  type FileLinkChangedLine,
  type FileLinkLine,
} from './checkpointFiles.js';
import {
  guardCheckpoint,
  type CheckpointGrants,
  type CheckpointGuardConnection,
} from './checkpointGuard.js';
import {
  FILE_LINK_OBJECT,
  FILE_OBJECT,
  FILE_VERSION_OBJECT,
  holdsCustomSettings,
} from './checkpointScope.js';
import {
  SHARE_TYPE_WORDS,
  USER_LINK_WORDS,
  insertFileLinks,
  nothingWritten,
  removeFileLinks,
  shareFileLinks,
  type FileLinksWritten,
} from './fileLinksWrite.js';
import {
  OrgReadStopped,
  compositeReader,
  type CompositeReader,
  type CountedPage,
  type OrgRow,
} from './compositeQueries.js';
import {
  RECYCLE_BIN_DAYS,
  newFolderId,
  previewDirOf,
  rewindDirOf,
  undoEndsAt,
  type CheckpointFolder,
  type OrgCheckpointStore,
  type OrgLock,
  type OrgLockHolder,
} from './OrgCheckpointStore.js';
import { AcceptedBefore } from './acceptedBefore.js';
import {
  changedSince,
  dataChangesOf,
  markRewindBegun,
  maskedAsideOf,
  withMaskedAside,
  type MaskedAside,
} from './dataChangeMarks.js';
import {
  changedBeforeWriting,
  changedSinceShown,
  whoseChange,
  type ChangedBefore,
} from './changedBeforeWriting.js';
import { deletedSpoolOf, liveSpoolOf, readStreams, spooledRows } from './orgStreams.js';
import { maskedAsShown } from './maskedShown.js';
import { outsideAlongOf } from './outsideAlong.js';
import { addOutsideWent } from './outsideWent.js';
import { ORG_ACCESS, actAccessOf, type ActAccess } from './rewindAccess.js';
import { firedCount, remakeUnasked, type RemakeUnasked } from './rewindBounds.js';
import { countedJobs } from './rewindCalls.js';
import { rewindEndedLeaving, type LeftDiffering } from './rewindForetold.js';
import { classFileOf, recreatable, rewindDiff, type RewindClass } from './rewindDiff.js';
import {
  actDeliverability,
  afterLeaseEmailsRefusal,
  checkpointEmails,
  checkpointEmailsUncounted,
  draftedByPlan,
  emailsOfLimit,
  emailsRefusal,
  emailsUncountedWords,
  statusBackByPlan,
  writtenByPlan,
  type EmailLimits,
  type WrittenRecords,
} from './rewindEmails.js';
import {
  budgetRefusal,
  fileStorageRefusal,
  readBudget,
  relationshipsOf,
  rewindWritesCost,
  type ObjectRelationships,
} from './rewindEstimate.js';
import {
  IDS_PER_LINE,
  openRewindJournal,
  otherRewindOf,
  removeEarlierJournals,
  takenUpNext,
  undoCannotOfJournal,
  type EarlierJournalRemoved,
  type RewindJournal,
  type RewindJournalRead,
} from './rewindJournal.js';
import { CHECKPOINT_VALUE_NOT_TAKEN, RefusedValues } from './refusedValues.js';
import { readingByStamp } from '../../core/common/readByStamp.js';
import { readerByStamp } from './readerByStamp.js';
import { RefusedWhole } from './refusedWhole.js';
import { addMadeWithout, madeUpFor, madeWithout } from './remadeRequired.js';
import { remakingUnderway } from './remakingUnderway.js';
import { giveOwedValues, type OwedValues } from './remadeValues.js';
import { noteRewindEnded, OrgClockWatch } from './rewindLedger.js';
import {
  bringingBack,
  givingBackAmong,
  othersOfARewind,
  signedByIt,
  type OthersOfARewind,
} from './rewindOthers.js';
import {
  heldInPlaceReason,
  diffOfPicked,
  rewindPlan,
  rewindWriters,
  snapshotRowsOf,
  type RewindPlan,
  type RewindPlanLeftReason,
} from './rewindPlan.js';
import {
  NO_UNDO_LEFT,
  noUndoRefusal,
  recreateRefusal,
  unseenOfPlan,
  unseenRefusal,
} from './rewindRefusals.js';
import { ChangesUnderWrites } from './changesUnderWrites.js';
import { EmailsMadeAgain } from './emailsMadeAgain.js';
import { withoutTheirsOf } from './emailsTakenUp.js';
import { EmailTasksTwice } from './emailTasksTwice.js';
import { keepingDescribes, type KeptDescribes } from './keptDescribes.js';
import { keepGivenBack } from './givenBack.js';
import { madeAgainWithout, madeWithoutWords } from './madeWithoutRefused.js';
import { withUserNames } from './residualNames.js';
import { undeleteStamps } from './undeleteStamps.js';
import { platformRecordsOf, withPersonContacts, NotMadeAgain } from './rewindPlatformRecords.js';
import { rewindPredatesRefusal, type SinceAccepted } from './sinceAccepted.js';
import {
  NotInBin,
  Recreated,
  SNAPSHOT_CHUNK_IDS,
  SnapshotIndex,
  type RecreatedPair,
} from './snapshotIndex.js';
import { addStays } from './rewindStays.js';
import { IdSpoolWriter, RecordKeySet, type IdSpool } from './spooledRunRecords.js';
import {
  confirmedDuplicateSets,
  DUPLICATE_SET_OBJECT,
  rewindDuplicateSets,
  setsLeftOf,
  withDuplicateSets,
} from './rewindDuplicateSets.js';
import { takeOrgOf, type TakeOrg } from './takeCheckpoint.js';
import { keepTypedSinceStop, typedNotes, type TypedSinceStop } from './typedSinceStop.js';
import { draftsLeftOf } from './draftsLeft.js';
import { neverByItsOwnUndelete } from '../../core/removal/recycleBin.js';
import { neverBackSaidAs, notRemadeWordsOf } from './notRemade.js';
import { settleNotInBin } from './undoRewind.js';
import { keptPointing } from './dependentsPointing.js';

// ─── Figures ─────────────────────────────────────────────────────────────────

/** The grain the org dates a write to: its second, truncated. */
const ORG_DATE_GRAIN_MS = 1_000;

/** How long Undo can bring back what a rewind deleted: the recycle bin's 15 days. */
const UNDO_WINDOW_MS = RECYCLE_BIN_DAYS * 24 * 60 * 60_000;

/** Ids a residual names at most: its count says how many there are. */
export const REWIND_RESIDUAL_IDS = 50;

/** Reasons a brick's result keeps of an object, as the bricks keep them: a few. */
const REASONS_KEPT = 5;

/** The classes of a diff a pass acts on, which name a record that still differs. */
const ACTED: readonly RewindClass[] = [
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

/**
 * What the verify names: the classes a pass acts on, and what cannot come
 * back or be given back. Not a carrier: in the recycle bin, a record the
 * checkpoint does not hold is as it was; what still differs of what it took
 * along is named on its own.
 */
const STILL_DIFFERING: readonly RewindClass[] = [
  ...ACTED.filter((cls) => cls !== 'carrier'),
  'goneForGood',
  'convertedLead',
  'activatedContract',
  'deletedWithCreatedParent',
  'deletedWithParentOutside',
  'deletedByOther',
  'outOfReach',
  'deletedBeforeMasking',
];

/**
 * Why a rewind read object by object leaves in the recycle bin what another
 * user deleted since (P-B3: Modify All on the object let a user see it there,
 * and its undelete was refused, `INSUFFICIENT_ACCESS_OR_READONLY`).
 */
export const OTHERS_DELETION_WORDS =
  'Left in the recycle bin: deleted since by another user, which only a user with View All ' +
  'Data and Modify All Data restores. Not made again: it is there still.';

/**
 * Why a rewind read object by object leaves a record of an object held
 * through what it hangs from that the recycle bin does not show it, or that
 * Salesforce answered is no longer there: what others deleted of it may be
 * there out of sight, and made again it would be there twice.
 */
export const OUT_OF_REACH_WORDS =
  "Left as it is: out of the user's reach. Without View All Data and Modify All Data, " +
  'nothing proves the user sees what others deleted of this object in the recycle bin, so it ' +
  'may be there out of sight, and it is never made again.';

/**
 * Why a rewind that leaves the fields masked since as they are leaves in the
 * recycle bin what was deleted before that masking ended: a masking reads
 * live records alone, and brought back, such a record would hold the values
 * the masking never read.
 */
export const DELETED_BEFORE_MASKING_WORDS =
  'Left in the recycle bin: deleted before DataOps masked fields of its object since the ' +
  'checkpoint, or with such a record, it would come back with the values the masking never ' +
  'read. Not made again. A rewind that gives the masked fields back (--accept-unmask, or its box ' +
  "on the Checkpoints page) brings it back, unmasking the org; a pipeline's Rewind step gives " +
  'none back: have it rewind to a checkpoint taken after the masking.';

/**
 * Why a rewind leaves as it is what the preview named it cannot take back,
 * by class: kept, with why.
 */
const LEFT_WORDS: Readonly<Record<LeftDiffering, string>> = {
  convertedLead:
    "Left converted: Salesforce can't unconvert a lead, and refuses any update of a converted one.",
  activatedContract:
    "Left activated: Salesforce won't set an activated contract back to Draft, so it is not given back.",
  deletedWithCreatedParent:
    'Left in the recycle bin: deleted with a record created since that Salesforce does not ' +
    'undelete on its own, it comes back with that record only.',
  deletedWithParentOutside:
    'Left in the recycle bin: deleted with its parent, a record of an object the checkpoint ' +
    'does not hold, it comes back with that record only. A checkpoint that holds that object ' +
    'brings it back.',
  deletedByOther: OTHERS_DELETION_WORDS,
  outOfReach: OUT_OF_REACH_WORDS,
  deletedBeforeMasking: DELETED_BEFORE_MASKING_WORDS,
};
const LEFT_AS_IT_IS: Readonly<Partial<Record<RewindClass, string>>> = LEFT_WORDS;

/** Which brick acts on the records of each class, whose refusal the verify quotes. */
const BRICK_OF: Readonly<Partial<Record<RewindClass, Brick>>> = {
  createdSince: 'removal',
  broughtBackSince: 'removal',
  comesBackWithParent: 'removal',
  giveBack: 'restore',
  inBin: 'undelete',
  withParent: 'undelete',
  deletedWhileTaken: 'undelete',
  toRecreate: 'recreate',
  carrier: 'undelete',
};

/** The bricks a pass writes through. */
type Brick = 'restore' | 'undelete' | 'recreate' | 'removal';

/** Why a plan keeps a record it would otherwise act on: the rewind's choice, never the org's. */
const KEPT_WORDS: Readonly<Partial<Record<RewindPlanLeftReason, string>>> = {
  outsideNotAccepted:
    'Kept: records outside the checkpoint created since hang from it, and their deletion was ' +
    'not accepted.',
  holdsLeft:
    'Kept: a record the rewind left hangs from it: its deletion would delete that record too, or ' +
    'Salesforce refuses it while that record is there.',
  noUndoNotAccepted:
    "Kept: Undo couldn't bring it back once deleted on its own, and that was not accepted.",
  beforeParentNotAccepted:
    "Kept: Undo couldn't bring it back once deleted before a record it points at, which the " +
    'rewind deletes next, and that was not accepted.',
  contactKept:
    'Kept: the relation of a contact made since to its own account, which Salesforce deletes ' +
    'only with the contact, and the rewind left the contact.',
  keyTaken:
    'Kept in the recycle bin: a row of this custom setting made or changed since holds its ' +
    'owner or its name, and brought back beside it the setting would hold two. It comes back ' +
    'once that row is gone.',
};

/**
 * Why a rewind kept a record it set out to delete: records it does not delete
 * hang from it — they existed at the checkpoint, were made while it was
 * taken, or someone changed them since the rewind began — and its delete
 * would take them along. Beside some kept as what hangs from them could not
 * be read, which of the two kept it is not known.
 */
function keptForWords({ heldBy, heldUnread = 0 }: ForgeUndoObjectResult): string {
  const unread = heldUnread > 0 ? ' or what hangs from it could not all be read,' : '';
  return (
    `Kept: records it does not delete hang from it (${heldBy.join(', ')}),${unread} and its ` +
    'deletion would delete them too.'
  );
}

/** What the verify says of a record it cannot tell a reason for. */
const STILL_DIFFERS = 'It still differs from the checkpoint once the org was read again.';

/** What a refusal before the first write did not do. */
const NOTHING_WRITTEN = 'No record was written.';

/** What fires that a line names at most, the rest counted. */
const FIRED_NAMED = 4;

/**
 * Why a rewind left a record the org answered is no longer in the recycle
 * bin, and what was to come back with it, though making records again was
 * accepted: making it again runs what its question did not ask about — what
 * the org runs as it is created, or as an order made as a draft is given
 * its status back — or what runs then could not all be read. The org's
 * answer is kept with the checkpoint: a rewind after it counts the record to
 * make again, and asks.
 */
export function notAskedWords(
  orgName: string,
  objects: readonly string[],
  unasked: RemakeUnasked,
): string {
  const as = objects.some((name) => STATUS_LIFECYCLES[name] !== undefined)
    ? 'as it is created or given its status back'
    : 'as it is created';
  const named = [...new Set(unasked.fired.map((each) => `${each.objectApiName}: '${each.name}'`))];
  const more = named.length - FIRED_NAMED;
  const what =
    named.length > 0
      ? `making it again runs what ${orgName} runs ${as} (` +
        `${named.slice(0, FIRED_NAMED).join(', ')}${more > 0 ? ` and ${more} more` : ''})`
      : `what ${orgName} runs ${as} could not all be read`;
  return (
    `Kept as it is: Salesforce answered it is no longer in the recycle bin, and ${what}, which ` +
    'this rewind did not ask about. Rewind again: its preview counts it to make again, and asks.'
  );
}

const ACCOUNT = 'Account';
const CONTACT = 'Contact';

/** The first three characters of the ids of an account and of a user, as a file's link names them. */
const ACCOUNT_PREFIX = '001';
const USER_PREFIX = '005';

/** The org's objects as its global describe lists them, as far as a bring back reads them. */
const globalObjectsSchema = z
  .object({
    sobjects: z.array(z.object({ name: z.string(), queryable: z.boolean().optional() }).loose()),
  })
  .loose();

/** What the org answers a read naming `IsDeleted` of an object that keeps no such field. */
const NO_RECYCLE_BIN = /No such column 'IsDeleted'/;

/**
 * Whether the children of `objectApiName` in the recycle bin are read without
 * a filter on `IsDeleted`, and told apart by it as they come: a file's links.
 * The org refuses a read of links by their file that filters on any field but
 * an id. Asked on a scratch org, through `queryAll`, of five files in the bin:
 * `… WHERE ContentDocumentId IN (…) AND IsDeleted = true` answered
 * "MALFORMED_QUERY: Implementation restriction: filtering on non-id fields is
 * only permitted when filtering by ContentDocumentLink.LinkedEntityId using
 * the equals operator."; `… WHERE ContentDocumentId IN (…)` answered their
 * five links, each `IsDeleted` true.
 */
function filtersBinAfter(objectApiName: string): boolean {
  return objectApiName.toLowerCase() === FILE_LINK_OBJECT.toLowerCase();
}

/**
 * A relationship whose children come back with a parent: the child object,
 * its field that names the parent, and, for an account's contacts in an org
 * with person accounts, that a person account's own contact is told apart.
 */
interface Cascade {
  child: string;
  field: string;
  persons?: true;
}

/** A record named in the bin as coming back with a parent: its object and its id. */
interface ChildRecord {
  objectApiName: string;
  id: string;
}

/**
 * The ids of `batch` whose undelete the org refused as not in the recycle
 * bin, by the answer it gave, one per id in their order: a list, or one
 * answer alone, each refusal's errors a list or one error.
 */
function answeredNotInBin(answer: unknown, batch: readonly string[]): string[] {
  const answers: unknown[] = Array.isArray(answer) ? answer : [answer];
  return batch.filter((_, place) => {
    const one = answers[place];
    if (typeof one !== 'object' || one === null) return false;
    const { success, errors } = one as { success?: unknown; errors?: unknown };
    if (success === true) return false;
    return (Array.isArray(errors) ? errors : [errors]).some((error) => {
      const words =
        typeof error === 'string'
          ? error
          : typeof error === 'object' && error !== null
            ? String((error as { message?: unknown }).message ?? '')
            : '';
      return neverByItsOwnUndelete(words) !== undefined;
    });
  });
}

/**
 * The ids of `batch` whose undelete the org answered refused, one answer per
 * id in their order, whatever its words: not brought back. A call that threw,
 * or an answer missing or that says neither, names none: the org may have
 * brought them back all the same.
 */
function answeredRefused(answer: unknown, batch: readonly string[]): string[] {
  const answers: unknown[] = Array.isArray(answer) ? answer : [answer];
  return batch.filter((_, place) => {
    const one = answers[place];
    return (
      typeof one === 'object' && one !== null && (one as { success?: unknown }).success === false
    );
  });
}

// ─── What a rewind works with ────────────────────────────────────────────────

/**
 * What a rewind reads an org through, as a take does — queries alone or in
 * composites, the global describe, the org's clock, the user it reads as —
 * and what a removal writes through: describes, updates, deletes, the
 * recycle bin.
 */
export interface RewindOrg extends TakeOrg {
  /** A page of a query, its count of every row it selects said too, as a removal reads it. */
  query(
    soql: string,
    options?: { scanAll?: boolean },
  ): Promise<CountedPage & { totalSize: number }>;
  describe(objectApiName: string): Promise<unknown>;
  update: RemovalOrg['update'];
  /**
   * Insert records of one object, 200 at most, each answered in their order:
   * what a rewind makes again of the records the recycle bin no longer gives
   * back.
   */
  create(objectApiName: string, records: Array<Record<string, unknown>>): Promise<unknown>;
  destroy(objectApiName: string, ids: string[]): Promise<unknown>;
  /** A query that reads the recycle bin too: one page. */
  queryDeleted(soql: string): Promise<{ records: unknown[] }>;
  /** A delete of one object through a Bulk API job, past the threshold a removal sends one at. */
  bulkDestroy?: RemovalOrg['bulkDestroy'];
  /** How a Bulk API job of a rewind that stopped is read back, as the rewind is undone. */
  ingestJobs?: RemovalOrg['ingestJobs'];
}

/** A jsforce connection, as a rewind reads and writes the org: archived tasks and events too. */
export function rewindOrgOf(conn: Connection): RewindOrg {
  const take = takeOrgOf(conn);
  const removal = removalOrg(conn, 'Checkpoint rewind', false);
  const { bulkDestroy, ingestJobs } = removal;
  return {
    get version() {
      return take.version;
    },
    request: (request) => take.request(request),
    query: async (soql, options) => await withArchivedActivities(conn).query<OrgRow>(soql, options),
    queryMore: (nextRecordsUrl) => take.queryMore(nextRecordsUrl),
    describeGlobal: () => take.describeGlobal(),
    serverTime: () => take.serverTime(),
    userId: () => take.userId(),
    describe: (objectApiName) => removal.describe(objectApiName),
    update: (objectApiName, records, condition) =>
      removal.update(objectApiName, records, condition),
    // A duplicate rule may hold a record made again for the one it was.
    create: (objectApiName, records) =>
      conn.sobject(objectApiName).create(records, { headers: recordWriteHeaders() }),
    destroy: (objectApiName, ids) => removal.destroy(objectApiName, ids),
    queryDeleted: (soql) => removal.queryDeleted(soql),
    ...(bulkDestroy ? { bulkDestroy } : {}),
    ...(ingestJobs ? { ingestJobs } : {}),
  };
}

/** The phase a rewind is in, as its progress says it. */
export type RewindPhase =
  | 'reading'
  | 'bringingBack'
  | 'recreating'
  | 'givingBack'
  | 'deleting'
  | 'checking';

/** How far a rewind is. */
export interface RewindProgress {
  phase: RewindPhase;
  /** The pass: the rewind, or its convergence pass. */
  pass: 1 | 2;
  percentage: number;
  step: string;
}

/** What a rewind works with. */
export interface RewindDeps {
  org: RewindOrg;
  /** Takes records out of the recycle bin by their ids (`conn.soap.undelete`). */
  undelete: UndeleteCall;
  /** Told of the records about to come back with those of an undelete, which it does not name. */
  alongside?: (ids: readonly string[]) => Promise<void>;
  /**
   * The store the checkpoint is kept in: the org's lock, the checkpoint's
   * last rewind, and the org's checkpoints, whose earlier rewinds' journals
   * go once the rewind ended.
   */
  store: Pick<OrgCheckpointStore, 'lock' | 'update' | 'checkpointsOf'>;
  /**
   * What the org runs as records of `objects` are brought back, updated or
   * deleted. Not given, nothing of it is read, and nothing is refused for it.
   */
  readAutomation?: (objects: readonly string[]) => Promise<ForgeTargetAutomation>;
  /**
   * What else of this machine is writing to the org, said as a refusal names
   * it, or nothing. Asked once the org's lock is held, before anything is read.
   */
  runWriting?: (organizationId: string) => Promise<string | undefined> | string | undefined;
  /** Asked before a pass's first delete when the user may not delete some objects' records. */
  onUndeletable?: RunRemovalOptions['onUndeletable'];
  /**
   * Told, once its gate let it through and before its first write, the
   * records it is about to add to the org per object — what it brings back
   * from the recycle bin, with its first pass, and makes again —: what the
   * storage gates of other runs into the org take off until it ends.
   */
  onWriting?: (adds: ReadonlyArray<{ objectApiName: string; records: number }>) => void;
  onProgress?: (progress: RewindProgress) => void;
  /** Stops the rewind before its next call to the org. */
  signal?: AbortSignal;
  /** This machine's clock: the ids of the reads and of the journal, and when it finished. */
  now?: () => Date;
  /**
   * Mute the org's automation for the rewind, asked (`muteAutomation`): its
   * mute planned from what was read of the automation its writes fire
   * (`muteForRun`). Not given, nothing is muted.
   */
  mute?: MuteOfWrites;
}

/**
 * Plan the mute of a rewind's or an undo's writes from what was read of the
 * org's automation; throws `MuteRefusedError` when it is refused.
 */
export type MuteOfWrites = (
  automation: ForgeTargetAutomation,
  writes: (objectApiName: string, write: ForgeAutomationWrite) => boolean,
) => Promise<RunMute>;

/**
 * Plan the mute of the writes of `steps`, when one was asked: the read the
 * gate is to take, and the mute to hold; a refusal, said as the act's own,
 * nothing assigned, with the read and the plan the gates after it judge: what
 * runs as the mute's plan, read from the automation alone, would leave it, as
 * the command line's dry run judges it (`planMute`).
 */
export async function muteOfSteps(
  mute: MuteOfWrites | undefined,
  automation: ForgeTargetAutomation | undefined,
  steps: ForgeRemovalSteps,
): Promise<
  | { automation?: ForgeTargetAutomation; mute?: RunMute }
  | { refusal: CheckpointRefusal; automation: ForgeTargetAutomation; plan: MutePlan }
> {
  if (!mute || !automation) return automation ? { automation } : {};
  try {
    const planned = await mute(automation, removalStepsWrites(steps));
    return { automation: planned.automation ?? automation, mute: planned };
  } catch (err: unknown) {
    if (!isMuteRefusedError(err)) throw err;
    const judged = planMute(automation, removalStepsWrites(steps));
    return {
      refusal: { code: 'MUTE', message: `${err.message} ${NOTHING_WRITTEN}` },
      automation: judged.automation,
      plan: judged.plan,
    };
  }
}

/**
 * Take the lease of `mute` before the act's first write, run `write`, and give
 * the lease back once it ends, whatever it ended on: what was muted, as it
 * ended, is handed to `ended`. `write` is handed the lease as it was read
 * back — none when nothing was to be assigned —, which it checks against its
 * plan before it writes: refused there, it writes nothing, and the lease is
 * given back all the same.
 *
 * A `write` that throws throws on with what was muted, as `whileMuted` hands
 * it (`mutedOfError`): the act ends with no result to carry it, and a set the
 * org would not take back went unsaid while it kept muting the user.
 */
export async function heldWhile<T>(
  mute: RunMute | undefined,
  runId: string,
  write: (held: HeldMute | undefined) => Promise<T>,
  ended: (muted: MutedAutomation) => void,
): Promise<T> {
  const held = mute?.prepared ? await mute.prepared.acquire(runId) : undefined;
  if (mute && !held) ended(mute.muted);
  let written: T;
  try {
    written = await write(held);
  } catch (err: unknown) {
    if (!held) throw err;
    const muted = await held.release();
    ended(muted);
    throw Object.assign(err instanceof Error ? err : new Error(String(err)), {
      mutedAutomation: muted,
    });
  }
  if (held) ended(await held.release());
  return written;
}

/** What a rewind is asked. */
export interface RewindRequest extends SinceAccepted {
  checkpoint: OrgCheckpoint;
  /** The checkpoint's folder: its snapshot, its previews, its rewinds' journals. */
  folder: CheckpointFolder;
  /** How the user knows the org: its alias, else its username. */
  orgName: string;
  /** The org as the registry holds it; undefined when it holds none, which the guard refuses. */
  registered: OrgTypeAndEdition | undefined;
  /** The user SandForge connects as. */
  username: string;
  /** The preview the user confirmed: the rewind acts on what of it still differs. */
  previewId: string;
  /**
   * The preview itself, when the rewind acts on it as read — the command
   * line rewinds from the diff it just showed, in the same command: no fresh
   * diff is read, and its Tr is the rewind's.
   */
  reusesPreview?: RewindDiff;
  /**
   * The objects of the checkpoint the rewind is limited to, by their API
   * names as the checkpoint holds them: see the module's comment. Absent,
   * every object.
   */
  objects?: readonly string[];
  /** Rewind even though the org runs automation as the rewind writes. */
  acceptAutomation: boolean;
  /**
   * Rewind even though the org delivers every email its automation sends, or
   * would not say whether it does, and what still runs as the rewind writes
   * sends some (`EMAILS_DELIVERED`). Not given, not accepted; never lifted by
   * `acceptAutomation`.
   */
  acceptEmails?: boolean;
  /**
   * Whether the rewind could have been asked to mute the org's automation:
   * the page's and the command line's can, a pipeline's step cannot. Not
   * muting, its refusal for the emails then names what the mute keeps quiet.
   */
  canMute?: boolean;
  /** Delete records Undo couldn't bring back. */
  acceptNoUndo: boolean;
  /** Make again, with new Ids, the records deleted since that the recycle bin no longer gives back. */
  acceptRecreate: boolean;
  /** A checkpoint of picked objects: delete too the records outside it that hang from what it deletes. */
  acceptOutside: boolean;
  /**
   * Read object by object: delete records whose delete takes along records
   * of objects the user is not proven to see whole (`RewindDiff.unseen`).
   */
  acceptUnseen: boolean;
}

/** How a rewind ended: what it did and what still differs, or the refusal it met before writing. */
export type RewindOutcome =
  | {
      rewound: true;
      result: RewindResult;
      /** What could not be read, kept or said, in plain words; never thrown. */
      notes: string[];
      /**
       * Whether the org delivered the emails what still ran sends, as read
       * before the first write, for the audit trail; absent when nothing that
       * ran sends one, so it was not read.
       */
      deliverability?: NonNullable<DeliverabilityGate['audit']>;
    }
  | {
      rewound: false;
      refusal: CheckpointRefusal;
      /**
       * What else its gate refused it for, once the org was read again, in
       * order: its automation and its emails beside the records Undo
       * couldn't bring back or it would make again. Absent when the refusal
       * is the only one.
       */
      alsoRefused?: CheckpointRefusal[];
    };

/** Why a rewind ended before it wrote anything: it was stopped. Nothing was written. */
export class RewindStopped extends Error {
  constructor() {
    super('The rewind was stopped before it wrote anything to the org.');
    this.name = 'RewindStopped';
  }
}

// ─── Small helpers ───────────────────────────────────────────────────────────

/** A record by its first fifteen characters. */
function keyOf(id: string): string {
  return id.slice(0, 15);
}

/** A date as the org gives it, `+0000` or `Z`, in milliseconds; NaN for anything else. */
function dateMs(value: unknown): number {
  const at = orgDateTime(value);
  return at === null ? Number.NaN : Date.parse(at);
}

/** The rows of a file of a read, or none when it holds none: a class nobody fell into has no file. */
async function* rowsOf(file: string): AsyncGenerator<OrgRow> {
  try {
    for await (const row of spooledRows(file)) yield row;
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

/** The links of a plan's file of one class, read whole: a pass's links are a few thousand at most. */
async function linksIn(file: string, cls: 'linkAdded' | 'linkRemoved'): Promise<FileLinkLine[]> {
  const links: FileLinkLine[] = [];
  for await (const row of rowsOf(file)) {
    const parsed = fileLinkLineSchema.safeParse(row);
    if (!parsed.success) {
      throw new Error(`A line of ${file} names no ${cls} link: the plan is not whole.`);
    }
    links.push(parsed.data);
  }
  return links;
}

/** The links of a plan's file of links whose sharing changed, each beside the sharing it has now. */
async function changedLinksIn(file: string): Promise<FileLinkChangedLine[]> {
  const links: FileLinkChangedLine[] = [];
  for await (const row of rowsOf(file)) {
    const parsed = fileLinkChangedLineSchema.safeParse(row);
    if (!parsed.success) throw new Error(`A line of ${file} names no link: the plan is not whole.`);
    links.push(parsed.data);
  }
  return links;
}

/** The org's objects as its global describe lists them, as far as the prefixes of their ids. */
const keyPrefixesSchema = z
  .object({
    sobjects: z.array(z.object({ name: z.string(), keyPrefix: z.string().nullish() }).loose()),
  })
  .loose();

/**
 * {@link guardCheckpoint}'s view of the org: it reads the answer's records
 * and next pages, nothing else of jsforce's query.
 */
function guardConnectionOf(org: RewindOrg): CheckpointGuardConnection {
  return {
    query: (soql: string) => org.query(soql),
    queryMore: (nextRecordsUrl: string) => org.queryMore(nextRecordsUrl),
  } as unknown as CheckpointGuardConnection;
}

/** A refusal under `code`. */
function refusedWith(code: CheckpointRefusalCode, message: string): RewindOutcome {
  return { rewound: false, refusal: { code, message } };
}

/** A gate's refusals, in order: the first its refusal, the others beside it. */
function refusedFor(
  refusal: CheckpointRefusal,
  alsoRefused: readonly CheckpointRefusal[],
): RewindOutcome {
  return {
    rewound: false,
    refusal,
    ...(alsoRefused.length > 0 ? { alsoRefused: [...alsoRefused] } : {}),
  };
}

/** The refusal of a rewind while a take, another rewind or an undo of the org holds its lock. */
export function rewindHeldRefusal(orgName: string, holder: OrgLockHolder): CheckpointRefusal {
  const what =
    holder.operation === 'take'
      ? `A checkpoint of ${orgName} is being taken`
      : holder.operation === 'rewind'
        ? `A rewind is writing to ${orgName}`
        : holder.operation === 'undo'
          ? `An undo is writing to ${orgName}`
          : holder.operation === 'empty'
            ? `An emptying of its objects is writing to ${orgName}`
            : `SandForge is deleting checkpoints of ${orgName}`;
  return {
    code: 'RUN_WRITING',
    message:
      `${what} (process ${holder.pid} on ${holder.host}): rewind once it has ended. ` +
      'No record was read or written.',
  };
}

/**
 * Why a rewind may not act on the preview it was handed as read: read with
 * View All Data and Modify All Data, which its user no longer has, or
 * reading objects its user no longer holds whole. Nothing when it may.
 */
function accessChangedSince(preview: RewindDiff, access: ActAccess): string[] {
  if (access.kind === 'org') return [];
  if (preview.access.kind === 'org') return ['View All Data and Modify All Data'];
  const unread = new Set(preview.unread.map((object) => object.objectApiName));
  return [...access.notHeld]
    .filter(([objectApiName]) => !unread.has(objectApiName))
    .map(([objectApiName, why]) => `${objectApiName}: ${why}`);
}

/**
 * The refusal of a rewind whose user can no longer read what its preview
 * read: the preview is read again, as the user can read it now.
 */
export function accessChangedRefusal(orgName: string, lost: readonly string[]): CheckpointRefusal {
  return {
    code: 'PERMISSIONS',
    message:
      `The preview read ${orgName} with permissions its user no longer has ` +
      `(${lost.join('; ')}). Preview the rewind again: it reads the org as the user can ` +
      `now. ${NOTHING_WRITTEN}`,
  };
}

/**
 * What lifts a rewind's refusal for the org's automation, in the panel's
 * words: the command line says its flag in their place.
 */
export const REWIND_AUTOMATION_LIFTED_BY = 'accept that it runs to rewind all the same';

/**
 * The refusal of a rewind whose writes fire the org's automation, not
 * accepted, and what of it sends emails that were not counted: there is no
 * preview of the rewind to have said it.
 */
export function rewindAutomationRefusal(
  orgName: string,
  automation: ForgeTargetAutomation,
  steps: ForgeRemovalSteps,
  emailsUncounted: string | undefined,
): CheckpointRefusal {
  const fired = firedOnRemovalStepsOf(automation, steps);
  const objects = [...new Set(fired.map((each) => each.objectApiName))];
  const makes = (steps.recreate ?? []).length > 0 ? 'makes them again, ' : '';
  const what =
    fired.length > 0
      ? `${firedCount(fired)} flow(s), trigger(s) or rule(s) of ${objects.join(', ')} run as the ` +
        `rewind brings records back, ${makes}gives them their values back or deletes them`
      : 'what runs as the rewind writes could not all be read, so automation may run';
  return {
    code: 'AUTOMATION',
    message:
      `${orgName}: ${what}. ${emailsUncountedWords('rewind', emailsUncounted)}Rewind refused; ` +
      `${REWIND_AUTOMATION_LIFTED_BY}. ${NOTHING_WRITTEN}`,
  };
}

/** What a read of the org's automation that failed answers: each part it reads left unread, and why. */
export function automationUnread(
  objects: readonly string[],
  reason: string,
): ForgeTargetAutomation {
  return {
    objectsRead: [...objects],
    objects: [],
    unread: (['flows', 'triggers', 'processes', 'workflowRules'] as const).map((part) => ({
      part,
      reason,
    })),
    conditionsNotRead: 0,
    conditionsBound: 0,
    requests: 0,
  };
}

/**
 * A brick's reason in a rewind's words. The bricks were written for a Sync
 * run's removal, which leaves a record "as the run wrote it": a rewind did
 * not write what it leaves, someone else did.
 */
export function inRewindWords(reason: string): string {
  return reason
    .replace(/the value from before is no longer taken/g, CHECKPOINT_VALUE_NOT_TAKEN)
    .replace(/left as the run wrote it\b/g, 'left as it is')
    .replace(/left as the run wrote them\b/g, 'left as they are')
    .replace(
      /^The values from before the run could not be read:/,
      "The checkpoint's values could not be read:",
    )
    .replace(
      /record\(s\) of the run stay, and were not sent\./,
      'record(s) the rewind would delete stay, and were not sent.',
    );
}

/** Add a reason to a result's, each once, a few at most. */
function addReason(reasons: string[], reason: string): void {
  if (reasons.length < REASONS_KEPT && !reasons.includes(reason)) reasons.push(reason);
}

/** Add `count` from `categories` of `tally`, in turn, as far as they hold it: what a retry settled. */
function settle<T extends object>(
  tally: T,
  categories: ReadonlyArray<keyof T>,
  count: number,
): void {
  let left = count;
  for (const category of categories) {
    if (left <= 0) return;
    const held = Number(tally[category] ?? 0);
    const taken = Math.min(held, left);
    (tally as Record<keyof T, unknown>)[category] = held - taken;
    left -= taken;
  }
}

// ─── The tally of the bricks ─────────────────────────────────────────────────

function emptyRestore(objectApiName: string): SyncRestoreObjectResult {
  return {
    objectApiName,
    planned: 0,
    restored: 0,
    keptChanged: 0,
    alreadyGone: 0,
    refused: 0,
    notKept: 0,
    reasons: [],
  };
}

function addRestore(into: SyncRestoreObjectResult, from: SyncRestoreObjectResult): void {
  into.planned += from.planned;
  into.restored += from.restored;
  into.keptChanged += from.keptChanged;
  into.alreadyGone += from.alreadyGone;
  into.refused += from.refused;
  into.notKept += from.notKept;
  if (from.notReached) into.notReached = (into.notReached ?? 0) + from.notReached;
  if (from.restoredWithout)
    into.restoredWithout = (into.restoredWithout ?? 0) + from.restoredWithout;
  for (const reason of from.reasons) addReason(into.reasons, reason);
}

function emptyUndelete(objectApiName: string): SyncUndeleteObjectResult {
  return {
    objectApiName,
    planned: 0,
    undeleted: 0,
    alreadyBack: 0,
    goneForGood: 0,
    refused: 0,
    reasons: [],
  };
}

function addUndelete(into: SyncUndeleteObjectResult, from: SyncUndeleteObjectResult): void {
  into.planned += from.planned;
  into.undeleted += from.undeleted;
  into.alreadyBack += from.alreadyBack;
  into.goneForGood += from.goneForGood;
  into.refused += from.refused;
  if (from.notReached) into.notReached = (into.notReached ?? 0) + from.notReached;
  for (const reason of from.reasons) addReason(into.reasons, reason);
}

function emptyRecreated(objectApiName: string): RewindRecreatedObject {
  return { objectApiName, planned: 0, created: 0, refused: 0, reasons: [] };
}

function addRecreated(into: RewindRecreatedObject, from: RewindRecreatedObject): void {
  into.planned += from.planned;
  into.created += from.created;
  into.refused += from.refused;
  if (from.notReached) into.notReached = (into.notReached ?? 0) + from.notReached;
  for (const reason of from.reasons) addReason(into.reasons, reason);
  addMadeWithout(into, from);
}

function addDeleted(into: ForgeUndoObjectResult, from: ForgeUndoObjectResult): void {
  into.planned += from.planned;
  into.deleted += from.deleted;
  into.alreadyGone += from.alreadyGone;
  into.keptChanged += from.keptChanged;
  addHeldByRefused(into, from);
  into.keptDependents += from.keptDependents;
  if (from.heldUnread !== undefined) into.heldUnread = (into.heldUnread ?? 0) + from.heldUnread;
  into.refused += from.refused;
  if (from.notVisible) into.notVisible = (into.notVisible ?? 0) + from.notVisible;
  if (from.notReached) into.notReached = (into.notReached ?? 0) + from.notReached;
  for (const object of from.heldBy) if (!into.heldBy.includes(object)) into.heldBy.push(object);
  for (const object of from.unchecked) {
    if (!into.unchecked.includes(object)) into.unchecked.push(object);
  }
  for (const reason of from.reasons) addReason(into.reasons, reason);
  if (from.filesLeft) {
    into.filesLeft = {
      count: (into.filesLeft?.count ?? 0) + from.filesLeft.count,
      names: [...(into.filesLeft?.names ?? []), ...from.filesLeft.names].slice(0, REASONS_KEPT),
    };
  }
}

/** What one pass did, object by object, and what each brick left, by record. */
class PassTally {
  readonly restored = new Map<string, SyncRestoreObjectResult>();
  readonly undeleted = new Map<string, SyncUndeleteObjectResult>();
  readonly recreated = new Map<string, RewindRecreatedObject>();
  readonly deleted = new Map<string, ForgeUndoObjectResult>();
  /** Per object, of {@link deleted}, the records that went with a record the removal deleted. */
  readonly wentAlong = new Map<string, number>();
  /** Per brick and object, the records it left: what the verify quotes its reasons for, and what the next pass retries. */
  readonly left: Record<Brick, Map<string, RecordKeySet>> = {
    restore: new Map(),
    undelete: new Map(),
    recreate: new Map(),
    removal: new Map(),
  };
  /** Of the records of {@link left} given back but for a value the org refused, which, and its words. */
  readonly refusedValues = new RefusedValues(inRewindWords);
  /** What the org said of each of the others it refused whole. */
  readonly refusedWhole = new RefusedWhole<Brick>(inRewindWords);
  /**
   * Per object, why its records given back after the deletions waited, and
   * those of them the org still refused or took without some fields.
   */
  readonly heldInPlace = new Map<string, { reason: string; ids: RecordKeySet }>();
  /**
   * Per object, the records the org answered are no longer in the recycle
   * bin, and what was to come back with them, left as they are: making them
   * again was not accepted.
   */
  readonly notInBin = new Map<string, RecordKeySet>();
  /**
   * By key, such records, and what was to come back with them, left though
   * making them again was accepted, with why: making them again runs what
   * the rewind's question did not ask about (`notAskedWords`).
   */
  readonly notAsked = new Map<string, string>();
  /**
   * Per object, the records it made again as drafts that a stop left before
   * their status went back, by their new Ids: drafts until a rewind again
   * gives it them.
   */
  readonly draftsLeft = new Map<string, string[]>();
  /** Per object, such records the checkpoint cannot make again: a file, or one it holds no values of. */
  readonly lost = new Map<string, RecordKeySet>();
  /**
   * Per object, such records of an object held through what it hangs from,
   * read object by object, never made again: out of the user's reach.
   */
  readonly outOfReach = new Map<string, RecordKeySet>();
  /** What it wrote to the links between files and records: removed, inserted again, shared again. */
  readonly links: Record<'unlink' | 'relink' | 'share', FileLinksWritten> = {
    unlink: nothingWritten(),
    relink: nothingWritten(),
    share: nothingWritten(),
  };
  wrote = false;
  cancelled = false;

  /** @param why - What the org refused them with, when it did. */
  leftBy(brick: Brick, objectApiName: string, ids: Iterable<string>, why?: string): void {
    let held = this.left[brick].get(objectApiName);
    if (!held) {
      held = new RecordKeySet();
      this.left[brick].set(objectApiName, held);
    }
    for (const id of ids) {
      held.add(id);
      if (why !== undefined) this.refusedWhole.add(brick, objectApiName, id, why);
    }
  }

  /** Name a record among those of `kept`. */
  mark(kept: 'notInBin' | 'lost' | 'outOfReach', objectApiName: string, id: string): void {
    let held = this[kept].get(objectApiName);
    if (!held) {
      held = new RecordKeySet();
      this[kept].set(objectApiName, held);
    }
    held.add(id);
  }

  /**
   * Per object, the records brought back that the give-back gave their
   * checkpoint values whole, or found gone — one the org refused to bring
   * back —, left out of {@link restored}: part of bringing them back. What it
   * refused or kept of them stays there, with why.
   */
  readonly cameBackGiven = new Map<string, RecordKeySet>();
  /** How many of those it gave their values whole. */
  cameBackRestored = 0;

  /**
   * Add what a give-back did, less what `cameBack` names of its records that
   * it gave their values whole (`restored`) or found gone (`alreadyGone`).
   */
  restore(
    from: SyncRestoreObjectResult,
    cameBack?: { restored: readonly string[]; alreadyGone: readonly string[] },
  ): void {
    const into = this.restored.get(from.objectApiName) ?? emptyRestore(from.objectApiName);
    const restored = cameBack?.restored.length ?? 0;
    const gone = cameBack?.alreadyGone.length ?? 0;
    addRestore(into, {
      ...from,
      planned: from.planned - restored - gone,
      restored: from.restored - restored,
      alreadyGone: from.alreadyGone - gone,
      reasons: from.reasons.map(inRewindWords),
    });
    this.restored.set(from.objectApiName, into);
    if (restored + gone === 0 || !cameBack) return;
    const given = this.cameBackGiven.get(from.objectApiName) ?? new RecordKeySet();
    for (const id of [...cameBack.restored, ...cameBack.alreadyGone]) given.add(id);
    this.cameBackGiven.set(from.objectApiName, given);
    this.cameBackRestored += restored;
  }

  undelete(from: SyncUndeleteObjectResult): void {
    const into = this.undeleted.get(from.objectApiName) ?? emptyUndelete(from.objectApiName);
    addUndelete(into, from);
    this.undeleted.set(from.objectApiName, into);
  }

  recreate(from: RewindRecreatedObject): void {
    const into = this.recreated.get(from.objectApiName) ?? emptyRecreated(from.objectApiName);
    addRecreated(into, from);
    this.recreated.set(from.objectApiName, into);
  }

  delete(objects: readonly ForgeUndoObjectResult[]): void {
    for (const from of objects) {
      const into = this.deleted.get(from.objectApiName);
      const worded = { ...from, reasons: from.reasons.map(inRewindWords) };
      if (into) addDeleted(into, worded);
      else this.deleted.set(from.objectApiName, structuredClone(worded));
    }
  }

  /**
   * Add what went with a record the removal deleted, never sent: deleted, and
   * counted so, ahead of what the removal answered for the records it was
   * handed, children first.
   */
  goneAlong(went: ReadonlyArray<{ objectApiName: string; count: number }>): void {
    this.delete(
      went.map(({ objectApiName, count }) => ({
        objectApiName,
        planned: count,
        deleted: count,
        alreadyGone: 0,
        keptChanged: 0,
        keptDependents: 0,
        refused: 0,
        heldBy: [],
        unchecked: [],
        reasons: [],
      })),
    );
    for (const { objectApiName, count } of went) {
      this.wentAlong.set(objectApiName, (this.wentAlong.get(objectApiName) ?? 0) + count);
    }
  }
}

/**
 * Of what a plan names going with a record it hands the removal
 * ({@link RewindPlan.along}), per object, the records whose record the
 * removal did not leave: gone to the recycle bin with it. What hangs from a
 * record it left stays with that record, the record's to say.
 */
async function wentAlongOf(
  along: RewindPlan['along'],
  left: (id: string) => boolean,
): Promise<Array<{ objectApiName: string; count: number }>> {
  const went: Array<{ objectApiName: string; count: number }> = [];
  for (const { objectApiName, file } of along) {
    let count = 0;
    for await (const row of rowsOf(file)) {
      if (typeof row.parent === 'string' && !left(row.parent)) count++;
    }
    if (count > 0) went.push({ objectApiName, count });
  }
  return went;
}

/** The records of `spools`, per object, by key. */
async function keysOf(spools: readonly IdSpool[]): Promise<Map<string, RecordKeySet>> {
  const keys = new Map<string, RecordKeySet>();
  for (const spool of spools) {
    for (const { objectApiName } of spool.objects) {
      const held = keys.get(objectApiName) ?? new RecordKeySet();
      for await (const ids of spool.pages(objectApiName)) for (const id of ids) held.add(id);
      keys.set(objectApiName, held);
    }
  }
  return keys;
}

/**
 * Of the records a later pass acted on, per object, those an earlier acted on
 * too: each one's outcome of that pass is replaced by its outcome of the
 * later — a failure it settles, or a success its own automation undid since.
 * One `uncounted` names of an object, which the earlier tallies left out, has
 * no outcome there to replace.
 */
async function retriedOf(
  second: readonly IdSpool[],
  first: readonly IdSpool[],
  uncounted: (objectApiName: string, id: string) => boolean = () => false,
): Promise<Map<string, number>> {
  const before = await keysOf(first);
  const seen = new Map<string, RecordKeySet>();
  const retried = new Map<string, number>();
  for (const spool of second) {
    for (const { objectApiName } of spool.objects) {
      const earlier = before.get(objectApiName);
      if (!earlier) continue;
      const counted = seen.get(objectApiName) ?? new RecordKeySet();
      seen.set(objectApiName, counted);
      for await (const ids of spool.pages(objectApiName)) {
        for (const id of ids) {
          if (earlier.has(id) && !uncounted(objectApiName, id) && counted.add(id)) {
            retried.set(objectApiName, (retried.get(objectApiName) ?? 0) + 1);
          }
        }
      }
    }
  }
  return retried;
}

/** A pass that went, and the plan it went by. */
type PassDone = Pick<PlanMade, 'plan'> & { tally: PassTally };

/** What the passes did, the retries of those after the first counted once, by their last outcome. */
async function passesTally(
  firstPass: PassDone,
  later: readonly PassDone[],
): Promise<{
  deleted: ForgeUndoObjectResult[];
  restored: SyncRestoreObjectResult[];
  undeleted: SyncUndeleteObjectResult[];
  recreated: RewindRecreatedObject[];
  /** Of {@link deleted}, per object, what went with a record the removal deleted. */
  wentAlong: Array<{ objectApiName: string; count: number }>;
}> {
  const first = firstPass.tally;
  const deleted = new Map(
    [...first.deleted].map(([name, result]) => [name, structuredClone(result)]),
  );
  const restored = new Map(
    [...first.restored].map(([name, result]) => [name, structuredClone(result)]),
  );
  const undeleted = new Map(
    [...first.undeleted].map(([name, result]) => [name, structuredClone(result)]),
  );
  const recreated = new Map(
    [...first.recreated].map(([name, result]) => [name, structuredClone(result)]),
  );
  for (const [at, { tally, plan }] of later.entries()) {
    const earlier = [firstPass, ...later.slice(0, at)];
    const restoreRetried = await retriedOf(
      [plan.giveBack.beforeDeletes, plan.giveBack.afterDeletes],
      earlier.flatMap(({ plan: { giveBack } }) => [giveBack.beforeDeletes, giveBack.afterDeletes]),
      (name, id) => earlier.some((pass) => pass.tally.cameBackGiven.get(name)?.has(id) === true),
    );
    for (const [name, from] of tally.restored) {
      const into = restored.get(name) ?? emptyRestore(name);
      const retried = restoreRetried.get(name) ?? 0;
      settle(
        into,
        [
          'refused',
          'notReached',
          'notKept',
          'keptChanged',
          'restoredWithout',
          'alreadyGone',
          'restored',
        ],
        retried,
      );
      into.planned -= Math.min(retried, into.planned);
      addRestore(into, from);
      restored.set(name, into);
    }
    const undeleteRetried = await retriedOf(
      [plan.bringBack],
      earlier.map((pass) => pass.plan.bringBack),
    );
    for (const [name, from] of tally.undeleted) {
      const into = undeleted.get(name) ?? emptyUndelete(name);
      const retried = undeleteRetried.get(name) ?? 0;
      settle(into, ['refused', 'notReached', 'goneForGood', 'alreadyBack', 'undeleted'], retried);
      into.planned -= Math.min(retried, into.planned);
      addUndelete(into, from);
      undeleted.set(name, into);
    }
    // What a later pass makes again an earlier could not: its refusals settled.
    const recreateRetried = await retriedOf(
      [plan.recreate],
      earlier.map((pass) => pass.plan.recreate),
    );
    for (const [name, from] of tally.recreated) {
      const into = recreated.get(name) ?? emptyRecreated(name);
      const retried = recreateRetried.get(name) ?? 0;
      settle(into, ['refused', 'notReached', 'created'], retried);
      into.planned -= Math.min(retried, into.planned);
      addRecreated(into, from);
      recreated.set(name, into);
    }
    const removalRetried = await retriedOf(
      [plan.deletes.spool],
      earlier.map((pass) => pass.plan.deletes.spool),
    );
    for (const [name, from] of tally.deleted) {
      const into = deleted.get(name);
      if (!into) {
        deleted.set(name, structuredClone(from));
        continue;
      }
      const retried = removalRetried.get(name) ?? 0;
      settle(
        into,
        ['refused', 'keptDependents', 'keptChanged', 'notVisible', 'alreadyGone', 'deleted'],
        retried,
      );
      into.planned -= Math.min(retried, into.planned);
      addDeleted(into, from);
    }
  }
  const all = [first, ...later.map(({ tally }) => tally)];
  for (const [name, { reason }] of all.flatMap(({ heldInPlace }) => [...heldInPlace])) {
    const result = restored.get(name);
    if (result) addReason(result.reasons, reason);
  }
  // Each went once: what went in a pass is no longer there for the next.
  const wentAlong = new Map<string, number>();
  for (const [name, count] of all.flatMap((tally) => [...tally.wentAlong])) {
    wentAlong.set(name, (wentAlong.get(name) ?? 0) + count);
  }
  return {
    deleted: [...deleted.values()],
    restored: [...restored.values()],
    undeleted: [...undeleted.values()],
    recreated: [...recreated.values()],
    wentAlong: [...wentAlong].map(([objectApiName, count]) => ({ objectApiName, count })),
  };
}

// ─── A read of the org since the checkpoint ──────────────────────────────────

/** A diff read by the rewind, or the preview it acts on, and its folder. */
interface DiffRead {
  diff: RewindDiff;
  dir: string;
}

/** A plan the rewind made, as the verify reads what it acted on and what it kept. */
interface PlanMade {
  plan: RewindPlan;
  /** Per object, every record a class of the plan names: what it acted on. */
  acted: Map<string, RecordKeySet>;
  /** The records an earlier removal left, not deleted again: see `rewindStays.ts`. */
  stays?: RecordKeySet;
}

/** The objects whose records each step of a plan writes, and what a removal sets back to Draft. */
function stepsOf(plan: RewindPlan): ForgeRemovalSteps {
  const objects = plan.objects;
  // What goes with a parent it deletes runs nothing of its own: Salesforce
  // ran neither the trigger nor the flow of a task deleted with its contact,
  // nor of a contact deleted with its account (GC3, GC4).
  const deleted = objects
    .filter((object) => object.deleted + object.nextPassDeleted > 0)
    .map((object) => object.objectApiName);
  return {
    bringBack: objects
      .filter((object) => object.broughtBack + object.backWithParent + (object.carriers ?? 0) > 0)
      .map((object) => object.objectApiName),
    recreate: objects
      .filter((object) => object.recreated > 0)
      .map((object) => object.objectApiName),
    // What it made again as a draft is given its status back: an update.
    giveBack: objects
      .filter(
        (object) =>
          object.givenBackFirst +
            object.givenBackAfter +
            object.givenBackNextPass +
            statusBackByPlan(object) >
          0,
      )
      .map((object) => object.objectApiName),
    // An order activated since is set back to Draft before its delete: the
    // platform deletes one no other way. Its emails count the same records.
    setToDraft: objects
      .filter((object) => draftedByPlan(object) > 0)
      .map((object) => object.objectApiName),
    delete: deleted,
  };
}

/**
 * {@link stepsOf} with the writes to the links between files and records:
 * a link removed is a delete, one inserted again an insert, one shared again
 * an update — what a trigger on links, common ("a file attached updates the
 * case"), runs on.
 */
function stepsWithLinks(plan: RewindPlan): ForgeRemovalSteps {
  const steps = stepsOf(plan);
  const { unlink, relink, share, unlinkFrom } = plan.links;
  const add = (step: readonly string[] | undefined, writes: boolean): string[] =>
    writes ? [...(step ?? []), FILE_LINK_OBJECT] : [...(step ?? [])];
  return {
    ...steps,
    delete: add(steps.delete, unlink.count + unlinkFrom.count > 0),
    recreate: add(steps.recreate, relink.count > 0),
    giveBack: add(steps.giveBack, share.count > 0),
  };
}

/** Links a plan writes on their own, or files whose links it removes. */
function linkWrites(plan: RewindPlan): number {
  const { unlink, relink, share, unlinkFrom } = plan.links;
  return unlink.count + relink.count + share.count + unlinkFrom.count;
}

/**
 * What `adds` take of the org's data storage, in MB, by the documented sizes
 * (`countedStorageBytes`): what a rewind or an undo about to write tells the
 * storage gates of other runs into the org (`RewindDeps.onWriting`).
 */
export function addedStorageMB(
  adds: ReadonlyArray<{ objectApiName: string; records: number }>,
): number {
  return (
    adds.reduce(
      (bytes, { objectApiName, records }) =>
        bytes + countedStorageBytes(objectApiName, { rows: records }),
      0,
    ) / BYTES_PER_MB
  );
}

/** The reasons a plan keeps a record it would delete, for what hangs from it. */
const KEPT_TO_DELETE: ReadonlySet<RewindPlanLeftReason> = new Set([
  'outsideNotAccepted',
  'holdsLeft',
  'contactKept',
]);

/**
 * Per object, the records to delete a plan keeps for what hangs from them,
 * and those they hang from: the read after its pass finds them still to
 * delete (`RewindEstimateInput.kept`).
 */
function keptOfPlan(plan: RewindPlan): Array<{ objectApiName: string; count: number }> {
  const kept = new Map<string, number>();
  for (const { objectApiName, reason, count } of plan.left) {
    if (KEPT_TO_DELETE.has(reason)) kept.set(objectApiName, (kept.get(objectApiName) ?? 0) + count);
  }
  return [...kept].map(([objectApiName, count]) => ({ objectApiName, count }));
}

/** Whether a plan writes anything to the org. */
function writes(plan: RewindPlan): boolean {
  return (
    plan.deletes.spool.count +
      plan.bringBack.count +
      plan.recreate.count +
      plan.giveBack.beforeDeletes.count +
      plan.giveBack.afterDeletes.count +
      linkWrites(plan) >
    0
  );
}

// ─── The rewind ──────────────────────────────────────────────────────────────

/**
 * The calls a rewind, or an undo of one, sends the org through `org`,
 * counted: a composite is one request, whatever it holds, and every SOAP call
 * one more — the clock, the user, each undelete — which a count of the
 * connection's REST requests does not see. A Bulk API job counts the calls it
 * says it sent (`BulkDeleteAnswer.requests`): opened, sent, closed, each read
 * of its state and of its results, one request each, as the org counted them.
 */
export function counted(
  org: RewindOrg,
  undelete: UndeleteCall,
): { org: RewindOrg; undelete: UndeleteCall; used: () => number; add: (requests: number) => void } {
  let used = 0;
  const one = <T>(call: () => Promise<T>): Promise<T> => {
    used++;
    return call();
  };
  const { ingestJobs } = org;
  const bulkDestroy = org.bulkDestroy?.bind(org);
  return {
    org: {
      get version() {
        return org.version;
      },
      request: (request) => one(() => org.request(request)),
      query: (soql, options) => one(() => org.query(soql, options)),
      queryMore: (nextRecordsUrl) => one(() => org.queryMore(nextRecordsUrl)),
      describeGlobal: () => one(() => org.describeGlobal()),
      serverTime: () => one(() => org.serverTime()),
      userId: () => one(() => org.userId()),
      describe: (objectApiName) => one(() => org.describe(objectApiName)),
      update: (objectApiName, records, condition) =>
        one(() => org.update(objectApiName, records, condition)),
      create: (objectApiName, records) => one(() => org.create(objectApiName, records)),
      destroy: (objectApiName, ids) => one(() => org.destroy(objectApiName, ids)),
      queryDeleted: (soql) => one(() => org.queryDeleted(soql)),
      ...(bulkDestroy
        ? {
            bulkDestroy: async (...sent: Parameters<typeof bulkDestroy>) => {
              let calls = 1;
              try {
                const answer = await bulkDestroy(...sent);
                calls = answer.requests ?? 1;
                return answer;
              } finally {
                used += calls;
              }
            },
          }
        : {}),
      ...(ingestJobs ? { ingestJobs: countedJobs(ingestJobs, one) } : {}),
    },
    undelete: (ids) => one(() => undelete(ids)),
    used: () => used,
    add: (requests) => {
      used += requests;
    },
  };
}

/**
 * Rewind an org to a checkpoint: see the module's comment.
 *
 * @returns What it did and what still differs, stopped part way included;
 *   or the refusal a guard or a gate gave, with nothing written.
 * @throws {RewindStopped} When it was stopped before it wrote anything.
 * @throws When a call to the org failed outright, or the checkpoint's files
 *   or the journal could not be read or written: the journal stays open, and
 *   the next rewind of the checkpoint takes it up.
 */
export async function rewindOrg(deps: RewindDeps, request: RewindRequest): Promise<RewindOutcome> {
  const { checkpoint, orgName, folder } = request;
  const marks = await dataChangesOf(folder);
  const changed = changedSince(marks, checkpoint);
  // What the rewind it takes up was accepted, if any, is not asked again.
  const accepted = await AcceptedBefore.of(deps.store, folder, checkpoint);
  const asked = accepted.withSince(request, marks, changed, checkpoint);
  if (asked.reusesPreview && asked.reusesPreview.previewId !== asked.previewId) {
    throw new Error('A rewind acts on the preview it names: the one given is another.');
  }
  const count = counted(deps.org, deps.undelete);
  // The user the guard reads object by object, when it does: what tells
  // their own deletions from others'.
  let userId: string | undefined;
  const guard = await guardCheckpoint(
    guardConnectionOf(count.org),
    {
      act: 'rewind',
      orgName,
      registered: asked.registered,
      username: asked.username,
      organizationId: checkpoint.org.organizationId,
      customSettings: holdsCustomSettings(checkpoint),
    },
    { userId: async () => (userId = await count.org.userId()) },
  );
  if (!guard.allowed) return { rewound: false, refusal: guard.refusal };
  const predates = rewindPredatesRefusal(
    orgName,
    marks,
    checkpoint,
    asked,
    changed,
    NOTHING_WRITTEN,
  );
  if (predates) return { rewound: false, refusal: predates };
  const locked = deps.store.lock(checkpoint.org.organizationId, 'rewind', checkpoint.checkpointId);
  if ('busy' in locked) return { rewound: false, refusal: rewindHeldRefusal(orgName, locked.busy) };
  let rewind: Rewind | undefined;
  try {
    const writing = await deps.runWriting?.(guard.org.id);
    if (writing !== undefined) return refusedWith('RUN_WRITING', writing);
    // The fields masked since its preview set aside, for every read and write
    // of it, unless it is asked to give them back.
    const unmask = asked.acceptUnmask === true;
    const reader = compositeReader(count.org, deps.signal);
    const previewDir = previewDirOf(folder, asked.previewId);
    const told = { ...asked, previewDir, marks, ...changed, reader, org: count.org, now: deps.now };
    const shown = unmask ? {} : await maskedAsShown(told);
    if ('refusal' in shown) return { rewound: false, refusal: shown.refusal };
    const { masked } = shown;
    rewind = new Rewind(
      deps,
      { ...asked, checkpoint: withMaskedAside(checkpoint, masked, unmask) },
      count,
      locked.lock,
      guard.queryAllFiles,
      { grants: guard.grants, ...(userId !== undefined ? { userId } : {}) },
      maskedAsideOf(masked, unmask),
      accepted,
    );
    return await rewind.go();
  } catch (err: unknown) {
    throw err instanceof OrgReadStopped ? new RewindStopped() : err;
  } finally {
    await rewind?.cleanUp();
    locked.lock.release();
  }
}

/** One rewind under way: see the module's comment. */
class Rewind {
  private org: RewindOrg;
  private readonly signal: AbortSignal | undefined;
  private readonly now: () => Date;
  private readonly notes: string[] = [];
  /** The folders of the reads it made, deleted once it is over. */
  private readonly ownDirs: string[] = [];
  /** Whether it went through: the preview it acted on is then deleted too. */
  private ended = false;
  private readonly kept: KeptDescribes;
  /** The org's objects, described once when a read needs them. */
  private global: Promise<unknown> | undefined;
  /** Per object of records that came back with a parent, the cascades of their own children. */
  private readonly cascadesOfObject = new Map<string, Promise<Cascade[]>>();
  /** Per object with a status lifecycle made again, the org's statuses and their categories, read once. */
  private readonly lifecycles = new Map<string, Promise<StatusCategories | undefined>>();
  /** The objects the org does not query, read once from its global describe. */
  private unqueried: Promise<ReadonlySet<string>> | undefined;
  /** The objects the org answered keep no recycle bin: no `IsDeleted` to read. */
  private readonly noBin = new Set<string>();
  /**
   * The sizes its removals' deletes go at once the org's automation refused
   * one for a limit, and the smaller calls they may still send: set once its
   * gate let it through, from what it read of the org's requests, and shared
   * by both passes — what the first sent is not the second's to send again.
   */
  private splitting: LimitSplitting = limitSplitting();
  /** Every date a write of the rewind left on a record, by id: its own doing, whoever the org names. */
  private readonly stamps: Record<string, string> = {};
  /** The same dates, by the record's key, in milliseconds. */
  private readonly stampOf = new Map<string, number>();
  /** What it gave back, for what someone changed in the moment before it wrote it. */
  private readonly underWrites = new ChangesUnderWrites();
  /** When its removals ran, and as whom. */
  private readonly spans: ForgeRemovalSpan[] = [];
  /** What went with the records it deleted and is not of the checkpoint, per object. */
  private readonly outsideWent = new Map<string, number>();
  /** The user the rewind writes as. */
  private userId = '';
  /** The users whose writes are the rewind's own, by their keys. */
  private owners = new Set<string>();
  /**
   * What came back with a carrier, by key, every pass of the journal: it goes
   * back to the bin with that carrier when the second pass deletes it, unless
   * someone changed it since it came back (`RunRemovalOptions.goesWithParent`).
   */
  private readonly carried = new RecordKeySet();
  /**
   * What the plans of its passes bring back from the recycle bin, and what
   * comes back with it, by key: given its checkpoint values once back, as it
   * comes back with those it had when deleted — part of bringing it back,
   * which the result does not count among what it gave back. The preview's
   * "to give back" counts what was changed since alone: a result that counted
   * both said it gave back five records for two.
   */
  private readonly comesBack = new RecordKeySet();
  /** Tr, in milliseconds, less the second the org dates to: what it dates no later was made before Tr. */
  private before = Number.NaN;
  /** When the rewind began, in milliseconds: before Tr, for one taken up after a stop. */
  private begun = Number.NaN;
  /** The tasks Salesforce wrote beside others as it tied emails. */
  private readonly twice = new EmailTasksTwice();
  /** What was changed before its first write, asked again just before it: never its own doing. */
  private early: ChangedBefore | undefined;
  /** What others change as it writes, read before each of its writes. */
  private others: OthersOfARewind | undefined;
  /** What someone typed on what it had given back, when it takes up one stopped part way. */
  private typedSinceStop: TypedSinceStop = [];
  /**
   * The duplicate record sets its preview named, by key: those the org's
   * rules made since the checkpoint of the records it deletes, the only ones
   * it takes (`rewindDuplicateSets.ts`). Those a pass hands its removal are
   * no later pass's to read again.
   */
  private confirmedSets: ReadonlySet<string> = new Set();
  /** Why the sets could not be read, before a pass's deletes or at its end, when the network cut the read. */
  private setsUnread: string | undefined;
  /** Of those, by key, the sets a pass found that its user may not delete: left, and said. */
  private readonly setsRefused = new Set<string>();
  /** The org's clock against this machine's, as the rewind last read it: for the ledger's line. */
  private readonly clock = new OrgClockWatch(() => this.now().getTime());
  /** What its user may read and write of each object, read once it reads the org. */
  private access: ActAccess = ORG_ACCESS;
  /** The objects it is limited to, by their API names as the checkpoint holds them; every object when absent. */
  private readonly picked: ReadonlySet<string> | undefined;
  /**
   * Per record, by key, the lookups its plans leave, by their names in lower
   * case: they name a record the rewind leaves deleted, and are neither given
   * back nor set on the record made again.
   */
  private readonly leftFields = new Map<string, Set<string>>();
  /**
   * What its question was asked on once it let the rewind write: the writes
   * of each step, and what of the org's automation still runs. A record the
   * org answers is no longer in the recycle bin is made again only where
   * that write ran nothing unasked (`remakeUnasked`), and whether it was
   * told to let what runs go, what could not be read among it. Absent when
   * no automation was read, which asks about nothing.
   */
  private asked:
    | { automation: ForgeTargetAutomation; steps: ForgeRemovalSteps; accepted: boolean }
    | undefined;
  /**
   * What its emails were counted on against what the org had left today of
   * each daily limit: the writes of its plan, then those of each record it
   * makes again of what the org answers is no longer in the recycle bin, as
   * it settles them. Absent when no automation was read.
   */
  private emailsCounted: { written: WrittenRecords[]; limits: EmailLimits } | undefined;

  constructor(
    private readonly deps: RewindDeps,
    private request: RewindRequest,
    private readonly count: ReturnType<typeof counted>,
    private readonly lock: OrgLock,
    /** Whether its user has Query All Files, as its guard read it: what its reads see of files. */
    private readonly queryAllFiles: boolean,
    /** What its guard read of its user's permissions, and their id when it read them object by object. */
    private readonly user: { grants: CheckpointGrants; userId?: string },
    /**
     * Of the fields masked since, set aside: what tells the records deleted
     * since that it leaves in the recycle bin, which a masking since may not
     * have reached. None when it gives them back.
     */
    private readonly maskedAside: MaskedAside | undefined,
    /** What the rewind it takes up was accepted, and what of this one its journal keeps. */
    private readonly accepted: AcceptedBefore,
  ) {
    this.org = this.clock.watched(count.org);
    this.signal = deps.signal;
    this.now = deps.now ?? (() => new Date());
    this.kept = keepingDescribes(
      readerByStamp(compositeReader(this.org, this.signal), request.checkpoint.objects),
    );
    this.picked = request.objects !== undefined ? new Set(request.objects) : undefined;
  }

  private stopped(): boolean {
    return this.signal?.aborted === true;
  }

  private progress(phase: RewindPhase, pass: 1 | 2, percentage: number, step: string): void {
    this.deps.onProgress?.({ phase, pass, percentage, step });
  }

  private describeGlobal(): Promise<unknown> {
    return (this.global ??= this.org.describeGlobal());
  }

  /** The org read again since the checkpoint, at `readAt`, into a folder of its own. */
  private async diff(readAt: string): Promise<DiffRead> {
    const previewId = newFolderId('pv', this.now());
    const dir = previewDirOf(this.request.folder, previewId);
    this.ownDirs.push(dir);
    const diff = await rewindDiff({
      checkpoint: this.request.checkpoint,
      folder: this.request.folder,
      reader: this.kept.reader,
      describeGlobal: () => this.describeGlobal(),
      previewId,
      readAt,
      queryAllFiles: this.queryAllFiles,
      access: this.access,
      ...(this.maskedAside !== undefined ? { maskedAside: this.maskedAside } : {}),
      ...(this.signal ? { signal: this.signal } : {}),
    });
    return { diff, dir };
  }

  /** A pass planned in a folder of its own, beside the read it is made from. */
  private async plan(
    pass: 1 | 2,
    confirmedDir: string,
    fresh: DiffRead,
    readAt: string,
    stays?: RecordKeySet,
  ): Promise<PlanMade> {
    const plan = await rewindPlan({
      checkpoint: this.request.checkpoint,
      pass,
      confirmedDir,
      freshDir: fresh.dir,
      readAt,
      ownWriters: rewindWriters(this.request.checkpoint.takenBy, this.userId),
      acceptOutside: this.request.acceptOutside,
      acceptNoUndo: this.request.acceptNoUndo,
      acceptRecreate: this.request.acceptRecreate,
      ...(pass === 2 && Object.keys(this.stamps).length > 0
        ? { removalStamps: { ...this.stamps } }
        : {}),
      ...(pass === 2 && this.spans.length > 0 ? { removalSpans: [...this.spans] } : {}),
      ...(pass === 2 ? { recreated: await Recreated.read(this.request.folder) } : {}),
      ...(pass === 2 && this.others ? { typedSince: this.others.typed.since } : {}),
      ...(this.early !== undefined ? { changedBefore: this.early } : {}),
      ...(stays ? { stays } : {}),
      ...(this.picked !== undefined
        ? {
            objects: this.picked,
            heldRows: snapshotRowsOf(this.request.checkpoint, this.request.folder),
          }
        : {}),
      dir: join(fresh.dir, `plan${pass}-${randomBytes(4).toString('hex')}`),
      ...(this.signal ? { signal: this.signal } : {}),
    });
    const acted = new Map<string, RecordKeySet>();
    for (const { objectApiName } of this.request.checkpoint.objects) {
      const held = new RecordKeySet();
      for (const cls of ACTED) {
        const comesBack = cls === 'inBin' || cls === 'withParent';
        for await (const row of rowsOf(classFileOf(plan.dir, objectApiName, cls))) {
          if (typeof row.Id !== 'string') continue;
          held.add(row.Id);
          if (comesBack) this.comesBack.add(row.Id);
        }
      }
      if (held.size > 0) acted.set(objectApiName, held);
    }
    return { plan, acted, ...(stays ? { stays } : {}) };
  }

  /** The relationships of the objects the reads described, for the estimate. */
  private async relationships(): Promise<Map<string, ObjectRelationships>> {
    const read = this.global;
    const worked = read
      ? new Set((await workedObjects({ describeGlobal: () => read })).keys())
      : undefined;
    const inCheckpoint = new Set(
      this.request.checkpoint.objects.map(({ objectApiName }) => objectApiName.toLowerCase()),
    );
    // A checkpoint that holds files holds their links and versions with them,
    // as its preview counts them: no relationship to either leads outside it.
    if (this.request.checkpoint.files !== undefined) {
      for (const held of [FILE_LINK_OBJECT, FILE_VERSION_OBJECT]) {
        inCheckpoint.add(held.toLowerCase());
      }
    }
    // What its preview read of the relationships something points through,
    // as its removal asks them first (`dependentsPointing.ts`).
    const pointing = await keptPointing(previewDirOf(this.request.folder, this.request.previewId));
    const relationships = new Map<string, ObjectRelationships>();
    for (const [objectApiName, body] of this.kept.bodies) {
      const read = relationshipsOf(body, { inCheckpoint, ...(worked ? { worked } : {}) });
      const pointed = pointing.get(objectApiName);
      relationships.set(
        objectApiName,
        pointed !== undefined ? { ...read, pointing: pointed } : read,
      );
    }
    return relationships;
  }

  async go(): Promise<RewindOutcome> {
    const { checkpoint, orgName, folder } = this.request;
    const budget = await readBudget(this.org, orgName);
    if (this.stopped()) throw new RewindStopped();

    // ─── Tr, the read it acts on, and the first pass ───
    this.progress('reading', 1, 5, `Reading ${orgName} again`);
    const reused = this.request.reusesPreview;
    let tr: string;
    let fresh: DiffRead;
    let first: PlanMade;
    try {
      this.access = await actAccessOf({
        grants: this.user.grants,
        ...(this.user.userId !== undefined ? { userId: this.user.userId } : {}),
        username: this.request.username,
        checkpoint,
        reader: this.kept.reader,
      });
      const changed = reused ? accessChangedSince(reused, this.access) : [];
      if (changed.length > 0) {
        return { rewound: false, refusal: accessChangedRefusal(orgName, changed) };
      }
      tr = reused ? reused.readAt : await this.org.serverTime();
      this.before = Date.parse(tr) - ORG_DATE_GRAIN_MS;
      if (!Number.isFinite(this.before)) throw new Error(`Not a date: ${tr}`);
      const shownDir = previewDirOf(folder, this.request.previewId);
      fresh = reused ? { diff: reused, dir: shownDir } : await this.diff(tr);
      // Read again since the preview: what was confirmed and changed again
      // meanwhile is no longer what was confirmed, and is left.
      if (!reused) {
        this.early = await changedSinceShown(this.request, fresh.dir, ACTED);
      }
      const asked = this.request;
      const planned = await this.accepted.withPlan(asked, fresh, (accepts) => {
        this.request = { ...asked, ...accepts };
        return this.plan(1, shownDir, fresh, tr);
      });
      this.request = { ...asked, ...planned.accepts };
      first = planned.made;
      const { deletes, goesAlong } = first.plan;
      this.confirmedSets = await confirmedDuplicateSets(
        previewDirOf(folder, this.request.previewId),
        (id) => deletes.has(id) || goesAlong.has(id),
      );
    } catch (err: unknown) {
      if (err instanceof OrgReadStopped || this.stopped()) throw new RewindStopped();
      throw err;
    }

    // ─── What it refuses before it writes ───
    // Every refusal of its gate, in order, each read before it answers: told
    // of one at a time, a rewind given what lifts the first was refused next
    // for its automation, then its emails, where its preview had named all
    // of them.
    const refusals: CheckpointRefusal[] = [];
    const noUndo = first.plan.left.filter((entry) => NO_UNDO_LEFT.has(entry.reason));
    if (noUndo.length > 0) refusals.push(noUndoRefusal(noUndo));
    const notMade = first.plan.left.filter((entry) => entry.reason === 'recreateNotAccepted');
    if (notMade.length > 0) refusals.push(recreateRefusal(notMade));
    // What its deletions take along out of its user's sight goes uncounted.
    const unseen = unseenOfPlan(fresh.diff, first.plan);
    if (unseen.length > 0 && !this.request.acceptUnseen) {
      refusals.push(unseenRefusal(this.request.username, unseen));
    }
    // The files it brings back take file storage again, which the bin took
    // none of: past what the org has left, nothing is written.
    const overStorage = fileStorageRefusal(
      'rewind',
      await this.bringBackFiles(first.plan, fresh.dir),
      budget.fileStorage?.remaining,
      orgName,
    );
    if (overStorage) refusals.push(overStorage);
    // A rewind stopped part way that wrote, whose work the fresh read finds
    // done: its journal is taken up to end it, and its Undo stays offered.
    const { organizationId } = this.lock;
    const other = await otherRewindOf(this.deps.store, organizationId, checkpoint.checkpointId);
    const stoppedBefore = takenUpNext(checkpoint.lastRewind, other);
    const { store } = this.deps;
    const takes = { checkpoint, objects: this.request.objects, bodies: this.kept.bodies };
    const said = { orgName, readAt: tr, nothingDone: NOTHING_WRITTEN, now: this.now, takes };
    refusals.push(...(await remakingUnderway({ store, organizationId, org: this.org, ...said })));
    const writing = writes(first.plan);
    if (!writing) {
      const [refused, ...also] = refusals;
      if (refused) return refusedFor(refused, also);
      if (!stoppedBefore) return this.wroteNothing(fresh, first, budget.remaining);
    }
    const steps = stepsWithLinks(first.plan);
    let automation: ForgeTargetAutomation | undefined;
    if (writing && this.deps.readAutomation) {
      const objects = [
        ...new Set([
          ...(steps.bringBack ?? []),
          ...(steps.recreate ?? []),
          ...(steps.giveBack ?? []),
          ...(steps.setToDraft ?? []),
          ...(steps.delete ?? []),
        ]),
      ];
      try {
        automation = await this.deps.readAutomation(objects);
      } catch (err: unknown) {
        automation = automationUnread(objects, extractErrorMessage(err));
      }
      // Read through the host's own reader: counted as it says it sent them.
      this.count.add(automation.requests);
    }
    // Asked to mute, the rewind plans it from what it read, and its gate asks
    // only for what still runs; refused, it writes nothing, and the gates
    // after it judge what runs as the mute's plan would leave it, as the
    // command line's dry run judges it. Ending the list there, a rewind given
    // what lifts the mute's refusal would meet next what the gates after it
    // refuse, which its dry run names beside it.
    const read = automation;
    const muting = writing ? await muteOfSteps(this.deps.mute, automation, steps) : {};
    const muteRefused = 'refusal' in muting ? muting : undefined;
    const runMute = 'refusal' in muting ? undefined : muting.mute;
    if (muteRefused) refusals.push(muteRefused.refusal);
    if (muting.automation) automation = muting.automation;
    const plan = muteRefused ? muteRefused.plan : runMute?.plan;
    const acceptEmails = await this.accepted.acceptsEmails(
      this.request.acceptEmails === true,
      writing ? read : undefined,
      steps,
      plan,
    );
    // Whether the org delivers the emails of what still runs once the mute's
    // plan holds, read only when something may send one: as the user it
    // writes as, through the connection it counts, before anything is asked.
    const emails =
      writing && read
        ? await actDeliverability({
            act: 'rewind',
            orgName,
            automation: read,
            steps,
            ...(plan ? { plan } : {}),
            accepted: acceptEmails,
            mayMute: this.deps.mute === undefined && this.request.canMute === true,
            read: () => readEmailDeliverability(this.org),
          })
        : undefined;
    // What it sent so far, its reads and the automation's, and what its
    // writes and the reads after them take; the read of the deliverability
    // and the lease of its mute named apart. The lease goes through a
    // connection of its own: counted nowhere, a mute that assigns one set sent
    // six requests past its gate, and so did a lease another run left.
    // What goes with a parent is what goes with one it deletes, as its plan
    // says, not as the diff of every object says: the plan sends on their own
    // records the diff counts gone with their parent. What it writes to the
    // objects not picked is its plan's too (`unpickedActsOf`).
    const pickedDiff = diffOfPicked(fresh.diff, this.picked);
    const unpicked = this.unpickedWrites(fresh.diff, first.plan);
    const rest = rewindWritesCost({
      objects: checkpoint.objects,
      diff: {
        ...pickedDiff,
        objects: [...pickedDiff.objects, ...unpicked],
        withParentDeleted: first.plan.objects.flatMap(({ objectApiName, withParentDeleted }) =>
          withParentDeleted > 0 ? [{ objectApiName, count: withParentDeleted }] : [],
        ),
        undoCannot: first.plan.undoCannot,
      },
      ...(this.picked !== undefined ? { readDiff: fresh.diff, picked: this.picked } : {}),
      automationRequests: 0,
      relationships: await this.relationships(),
      ...(this.confirmedSets.size > 0 ? { duplicateSets: this.confirmedSets.size } : {}),
      ...(reused ? { reusesPreview: true } : {}),
      kept: keptOfPlan(first.plan),
      own: rewindWriters(checkpoint.takenBy, this.user.userId ?? ''),
    });
    const deliverability = deliverabilityPartOf(emails?.ofRun);
    const overBudget = budgetRefusal(
      'rewind',
      {
        run: this.count.used() - (deliverability.deliverability ?? 0) + rest.apiRequests,
        ...deliverability,
        ...mutePartOf(plan),
      },
      budget,
      orgName,
    );
    if (writing && overBudget) refusals.push(overBudget);
    this.splitting = limitSplitting(
      splitAllowanceOf(
        budget.remaining,
        this.count.used() + rest.apiRequests + muteLeaseRequests(plan),
      ),
    );
    // The emails its writes make the org send, against what it has left of
    // each daily limit: past them, no box lifts the refusal. Those of what
    // could not be read are not counted: the acceptance of the automation
    // that sends them covers them, and its refusal says so.
    const written = writtenByPlan(first.plan.objects);
    const overEmails = automation
      ? emailsRefusal('rewind', checkpointEmails(written, automation, budget.emails), orgName)
      : undefined;
    if (writing && overEmails) refusals.push(overEmails);
    const uncounted = automation ? checkpointEmailsUncounted(written, automation) : undefined;
    const acceptAutomation =
      automation !== undefined &&
      (await this.accepted.acceptsRuns(this.request.acceptAutomation, {
        automation,
        steps,
        ...(uncounted !== undefined ? { uncounted } : {}),
      }));
    if (
      automation &&
      !acceptAutomation &&
      (firedOnRemovalStepsOf(automation, steps).length > 0 ||
        blindedBy(automation.unread) ||
        uncounted !== undefined)
    ) {
      refusals.push(rewindAutomationRefusal(orgName, automation, steps, uncounted));
    }
    // The emails of what still runs, where the org delivers them all or would
    // not say: written only once they were accepted, which the acceptance of
    // the automation never stands for.
    if (writing && emails?.refusal) refusals.push(emails.refusal);
    const [refused, ...also] = refusals;
    if (refused) return refusedFor(refused, also);
    if (automation) {
      this.asked = { automation, steps, accepted: acceptAutomation };
      this.emailsCounted = { written: [...written], limits: budget.emails };
    }
    if (this.stopped()) throw new RewindStopped();
    // The user it writes as, read once it will write: what its own writes
    // and the automation they fire are told by, from the first write on.
    this.userId = await this.org.userId();
    this.owners = new Set(rewindWriters(checkpoint.takenBy, this.userId).map(keyOf));

    // ─── The journal, then the passes ───
    // What it brings back takes data storage again, which another run's
    // storage gate into the org would read as room left until the org counts
    // it: told before the first write, as those runs tell theirs.
    this.deps.onWriting?.(
      first.plan.objects.flatMap(
        ({ objectApiName, broughtBack, backWithParent, carriers, recreated }) => {
          const records = broughtBack + backWithParent + (carriers ?? 0) + recreated;
          return records > 0 ? [{ objectApiName, records }] : [];
        },
      ),
    );
    const journal = await openRewindJournal({
      folder,
      lock: this.lock,
      startedAt: tr,
      userId: this.userId,
      ...(checkpoint.takenBy.automatedProcessUserId !== undefined
        ? { automatedProcessUserId: checkpoint.takenBy.automatedProcessUserId }
        : {}),
      ...(other !== undefined ? { otherRewindId: other } : {}),
      now: this.now,
    });
    const accepts = { ...this.request, acceptAutomation, acceptEmails };
    let muted: MutedAutomation | undefined;
    try {
      const outcome = await heldWhile(
        runMute,
        `rewind ${checkpoint.checkpointId} ${tr}`,
        async (held): Promise<RewindOutcome> => {
          // The lease read back against its plan: a set it does not hold
          // leaves a sender running that no one was asked about.
          const relit =
            held && plan && read && emails
              ? afterLeaseEmailsRefusal({
                  act: 'rewind',
                  orgName,
                  automation: read,
                  steps,
                  plan,
                  held: held.outcome,
                  planned: emails.ofRun.senders,
                  ...(emails.ofRun.read ? { reading: emails.ofRun.read.reading } : {}),
                  accepted: acceptEmails,
                })
              : undefined;
          if (relit) return { rewound: false, refusal: relit };
          const kept = { limitedTo: this.picked, now: this.now() };
          await this.accepted.keep(journal.rewindId, accepts);
          await markRewindBegun(folder, journal.rewindId, checkpoint, kept);
          return this.passes(journal, tr, fresh, first, budget.remaining);
        },
        (ended) => {
          muted = ended;
        },
      ).catch((err: unknown) => {
        if (isMuteRefusedError(err)) {
          return {
            rewound: false as const,
            refusal: { code: 'MUTE' as const, message: `${err.message} ${NOTHING_WRITTEN}` },
          };
        }
        throw err;
      });
      const said = emails?.gate.audit;
      return outcome.rewound
        ? {
            ...outcome,
            ...(muted ? { result: { ...outcome.result, mutedAutomation: muted } } : {}),
            ...(said !== undefined ? { deliverability: said } : {}),
          }
        : outcome;
    } finally {
      await journal.close();
    }
  }

  /** A rewind whose first pass has nothing to write: what was read is what still differs. */
  private async wroteNothing(
    fresh: DiffRead,
    first: PlanMade,
    remaining: number,
  ): Promise<RewindOutcome> {
    const residual = await this.residualOf(fresh, fresh, [first], [new PassTally()]);
    const scope = await this.scopeOf(fresh, fresh);
    // The sets its preview named among what goes along stay with the records
    // they report, which it keeps: said all the same.
    const setsLeft = await this.setsLeft();
    const unread = this.unreadAtTheEnd(fresh.diff.unread);
    this.ended = true;
    return {
      rewound: true,
      result: this.resultOf({
        rewindId: newFolderId('rw', this.now()),
        // Something changed as it read the org: what it read no longer holds.
        status: residual.some((entry) => entry.reason === 'changedDuringRewind')
          ? 'unstable'
          : rewindEndedLeaving(residual.length + unread.length, true),
        tally: {
          deleted: setsLeft ? [setsLeft] : [],
          restored: [],
          undeleted: [],
          recreated: [],
          wentAlong: [],
        },
        residual,
        unread,
        passes: 1,
        leftToday: remaining,
        ...(scope ? { scope } : {}),
      }),
      notes: this.notes,
    };
  }

  private async passes(
    journal: RewindJournal,
    tr: string,
    fresh: DiffRead,
    planned: PlanMade,
    remaining: number,
  ): Promise<RewindOutcome> {
    const { checkpoint } = this.request;
    const begun = this.clock.orgNow().getTime();
    const prior = await journal.read();
    this.org = journal.namingCalls(this.org, () => this.clock.aheadMs());
    this.begun = Date.parse(prior.head.startedAt);
    this.twice.takesUp(prior.did);
    this.addStamps(prior.rewind.removalStamps ?? {});
    this.spans.push(...(prior.rewind.removalSpans ?? []));
    this.underWrites.takesUp(prior.did.givenBack.map(({ objectApiName }) => objectApiName));
    // A rewind taken up after a stop between its passes deletes the carriers
    // its first pass brought back: what came back with them goes with them.
    for (const { ids } of prior.did.carried ?? []) for (const id of ids) this.carried.add(id);
    // Before the checkpoint is told of this rewind: stopped or failed as it
    // asks and plans again, nothing was written, and its last rewind stays
    // the one Undo reaches.
    const writing = writes(planned.plan);
    let first = planned;
    try {
      if (writing) {
        const acted = { classes: ACTED, records: planned.acted, shown: this.early?.shown };
        const { reader } = this.kept;
        this.early = await changedBeforeWriting(reader, this.request, fresh, acted, this.signal);
        this.notes.push(...(this.early?.notes() ?? []));
        const confirmedDir = previewDirOf(this.request.folder, this.request.previewId);
        if (this.early?.found === true) first = await this.plan(1, confirmedDir, fresh, tr);
      }
      const read = { dir: fresh.dir, written: first.acted };
      this.typedSinceStop = await keepTypedSinceStop(this.org, journal, prior, read);
      this.notes.push(...typedNotes('rewind', this.typedSinceStop));
    } catch (err: unknown) {
      // Stopped: the pass below ends at once, having sent nothing.
      if (!(err instanceof OrgReadStopped) && !this.stopped()) throw err;
    }
    if (writing) {
      const { org, kept, clock, notes, picked, asked, userId, early, stampOf } = this;
      const own = { asked, userId, stampOf, since: begun, plan: planned.plan };
      const reading = { org, kept, clock, notes, picked, checkpoint, ...own };
      this.others = early && (await othersOfARewind(reading, early));
      this.org = this.others?.read.over(org) ?? org;
    }
    const undoUntil = new Date(Date.parse(prior.head.startedAt) + UNDO_WINDOW_MS).toISOString();
    let expiresAt = checkpoint.expiresAt;
    // What the checkpoint said of its last rewind before this one, given back
    // should this one write nothing: none when that was this one, stopped
    // part way and taken up now.
    let earlier: OrgCheckpoint['lastRewind'];
    await this.deps.store.update(checkpoint.checkpointId, (held) => {
      if (held.lastRewind?.rewindId !== journal.rewindId) earlier = held.lastRewind;
      return { ...held, lastRewind: { rewindId: journal.rewindId, undoUntil } };
    });

    const acting = writes(first.plan);
    const one = acting ? await this.pass(journal, first.plan, fresh.diff, 1) : new PassTally();
    const made: PlanMade[] = [first];
    /** The passes after the first that wrote. */
    const later: PassDone[] = [];
    let verify: DiffRead | undefined;
    let cancelled = one.cancelled;
    const again = async (read: DiffRead, stays?: RecordKeySet): Promise<DiffRead> => {
      const next = await this.plan(2, first.plan.dir, read, tr, stays);
      made.push(next);
      if (!writes(next.plan)) return read;
      const tally = await this.pass(journal, next.plan, read.diff, 2);
      later.push({ tally, plan: next.plan });
      cancelled = tally.cancelled;
      if (cancelled || !tally.wrote) return read;
      this.progress('checking', 2, 90, `Checking ${this.request.orgName}`);
      return this.diff(await this.org.serverTime());
    };
    try {
      if (!cancelled && one.wrote) {
        this.progress('reading', 2, 70, `Reading ${this.request.orgName} again`);
        verify = await again(await this.diff(await this.org.serverTime()));
      } else if (!cancelled && writing) {
        // Nothing went: the org is read again all the same, for what changed
        // under the refusals, by whom.
        this.progress('checking', 1, 90, `Checking ${this.request.orgName}`);
        verify = await this.diff(await this.org.serverTime());
      } else if (!cancelled) {
        verify = fresh;
      }
      // What was to go with a record its last removal left goes on its own.
      const stays = new RecordKeySet();
      while (!cancelled && verify) {
        const { plan, tally } = later[later.length - 1] ?? { plan: first.plan, tally: one };
        if (!(await addStays(stays, { along: plan.along, left: tally.left.removal }))) break;
        verify = await again(verify, stays);
      }
    } catch (err: unknown) {
      if (!(err instanceof OrgReadStopped) && !this.stopped()) throw err;
      cancelled = true;
    }
    const under = await this.underWrites.read({
      kept: this.kept,
      since: tr,
      own: rewindWriters(checkpoint.takenBy, this.userId),
      stampOf: this.stampOf,
      fieldsOf: this.allowLists(fresh.diff),
      ...(this.signal ? { signal: this.signal } : {}),
    });
    if (this.stopped()) cancelled = true;

    const tallies = [one, ...later.map((pass) => pass.tally)];
    const tally = await passesTally({ tally: one, plan: first.plan }, later);
    const setsLeft = cancelled ? undefined : await this.setsLeft();
    if (setsLeft) {
      const into = tally.deleted.find((object) => object.objectApiName === DUPLICATE_SET_OBJECT);
      if (into) addDeleted(into, setsLeft);
      else tally.deleted.push(setsLeft);
    }
    const residual =
      !cancelled && verify
        ? await this.residualOf(verify, fresh, made, [...tallies].reverse())
        : [];
    this.notes.push(...under.notes, ...(this.others?.typed.notes() ?? []));
    const writtenOver = await withUserNames(this.org, under.over, fresh.diff.userNames);
    const unread = !cancelled && verify ? this.unreadAtTheEnd(verify.diff.unread) : [];
    const scope = await this.scopeOf(!cancelled ? verify : undefined, fresh);
    const did =
      tally.deleted.some((object) => object.deleted > 0) ||
      tally.restored.some((object) => object.restored + (object.restoredWithout ?? 0) > 0) ||
      tally.undeleted.some((object) => object.undeleted > 0) ||
      tally.recreated.some((object) => object.created > 0) ||
      tallies.some(({ cameBackRestored }) => cameBackRestored > 0);
    const status: RewindStatus = cancelled
      ? 'cancelled'
      : writtenOver.length > 0 || residual.some((entry) => entry.reason === 'changedDuringRewind')
        ? 'unstable'
        : rewindEndedLeaving(residual.length + unread.length, did);

    const files = this.filesOf(residual, tallies);
    // Through with no record and no file's link written, it has nothing an
    // undo would take back, and offers none: live, a rewind every record of
    // which the org kept said "Nothing of the rewind … went through", then
    // offered its undo. Taken up after a stop, it has what its journal says
    // the stopped pass sent, as its ledger line does.
    const linked = (files?.unlinked ?? 0) + (files?.relinked ?? 0) + (files?.linksUpdated ?? 0);
    // Stopped, it is undone and taken up as far as its journal names a write
    // about to go: one stopped before its first sent the org nothing, and
    // has neither. Said stopped part way, it took the Undo of the rewind
    // before it away from the list from its start, that rewind's journal
    // still on disk.
    const undoable =
      did ||
      linked > 0 ||
      journal.unanswered ||
      ((cancelled || journal.resumed) && (await journal.facts()).lastWriteAt !== undefined);
    let removedJournals: EarlierJournalRemoved[] = [];
    if (cancelled && !undoable) {
      try {
        await this.deps.store.update(checkpoint.checkpointId, (held) => {
          delete held.lastRewind;
          return earlier ? { ...held, lastRewind: earlier } : held;
        });
      } catch (err: unknown) {
        this.notes.push(
          `The checkpoint could not be told the rewind stopped before it wrote anything ` +
            `(${extractErrorMessage(err)}): its list may not offer to undo the rewind before it.`,
        );
      }
    }
    if (!cancelled) {
      await journal.end(this.clock.aheadMs());
      this.ended = true;
      const endedAt = verify?.diff.readAt ?? this.now().toISOString();
      // Through with nothing written, it is not the org's last rewind: nothing
      // it did stands between the org and the rewind before it, which stays
      // the one Undo reaches, its journal kept rather than deleted by a
      // rewind that changed nothing.
      const lastRewind = undoable ? { rewindId: journal.rewindId, endedAt, undoUntil } : earlier;
      if (undoable && verify) await this.keepGivenBack(journal.rewindId, verify, begun);
      try {
        await this.deps.store.update(checkpoint.checkpointId, (held) => {
          expiresAt = held.expiresAt;
          delete held.lastRewind;
          return lastRewind ? { ...held, lastRewind } : held;
        });
      } catch (err: unknown) {
        this.notes.push(
          undoable
            ? `The checkpoint could not be told when the rewind ended (${extractErrorMessage(err)}): ` +
                'its list may not offer to undo it.'
            : `The checkpoint could not be told the rewind wrote nothing (${extractErrorMessage(err)}): ` +
                'its list may not offer to undo the rewind before it.',
        );
      }
      // Undo reaches the org's last rewind alone: the journals of its earlier
      // rewinds, which hold the values they wrote over, go now, each named.
      try {
        if (undoable) {
          removedJournals = await removeEarlierJournals(this.deps.store, this.lock, {
            checkpointId: checkpoint.checkpointId,
            rewindId: journal.rewindId,
          });
        }
      } catch (err: unknown) {
        this.notes.push(
          `The journals of the earlier rewinds of ${this.request.orgName} could not be deleted ` +
            `(${extractErrorMessage(err)}): they stay until their checkpoint is deleted.`,
        );
      }
    }
    const read = await journal.read();
    const undoCannot = this.undoCannotOf(read);
    const carriers = (read.did.carriers ?? []).map(({ objectApiName, ids }) => ({
      objectApiName,
      count: ids.length,
    }));
    // Stopped before its second pass deleted them again, the carriers it
    // brought back are in the org until it is rewound again.
    if (cancelled) {
      const deleted = new Set(read.did.deleted.flatMap(({ ids }) => ids.map(keyOf)));
      const alive = (read.did.carriers ?? [])
        .map(({ objectApiName, ids }) => ({
          objectApiName,
          count: ids.filter((id) => !deleted.has(keyOf(id))).length,
        }))
        .filter(({ count }) => count > 0);
      if (alive.length > 0) {
        this.notes.push(
          `Stopped with ${alive.map(({ objectApiName, count }) => `${count} ${objectApiName}`).join(', ')} ` +
            'record(s) brought back for a moment still in the org: deleting them had deleted ' +
            'records of the checkpoint. Rewind again to delete them, with what came back with them.',
        );
      }
    }
    // Made again as drafts, a stop left before their status went back.
    const draftsLeft = draftsLeftOf(tallies, REWIND_RESIDUAL_IDS);
    const outcome: RewindOutcome & { rewound: true } = {
      rewound: true,
      result: this.resultOf({
        rewindId: journal.rewindId,
        status,
        tally,
        residual,
        writtenOver,
        historyUnread: under.unread,
        unread,
        passes: 1 + later.length,
        leftToday: remaining,
        ...(undoable
          ? { undo: { until: undoEndsAt(undoUntil, expiresAt), cannot: undoCannot } }
          : {}),
        removedJournals,
        carriers,
        draftsLeft,
        ...(files ? { files } : {}),
        ...(scope ? { scope } : {}),
      }),
      notes: this.notes,
    };
    // A rewind that wrote is kept in its org's ledger, which outlives the
    // checkpoint: the histories mark the runs it took back. One stopped, or
    // taken up after a stop, counts what its journal says was sent, an
    // answer or not; one that went through, what the org answered it did.
    if (did || (read.lastWriteAt !== undefined && (cancelled || journal.resumed))) {
      const note = await noteRewindEnded({
        folder: this.request.folder,
        lock: this.lock,
        checkpoint,
        result: outcome.result,
        startedAt: tr,
        ...(!cancelled && verify ? { endedAt: verify.diff.readAt } : {}),
        clock: this.clock,
      });
      if (note !== undefined) this.notes.push(note);
    }
    // Through with nothing written, or stopped before it sent anything, its
    // journal holds nothing to undo or take up, and only values it kept to
    // write over and never did: it goes, closed first, as the journals of
    // earlier rewinds go once a later one ends.
    if (!undoable) {
      await journal.close();
      try {
        await rm(rewindDirOf(this.request.folder, journal.rewindId), {
          recursive: true,
          force: true,
        });
      } catch (err: unknown) {
        this.notes.push(
          `The journal of this rewind, which wrote nothing, could not be deleted ` +
            `(${extractErrorMessage(err)}): it stays until a later rewind that writes ends, ` +
            'or its checkpoint is deleted.',
        );
      }
    }
    return outcome;
  }

  /**
   * What the passes did to the links between files and records, a link done
   * once counted once, and the links the org refused as the verify names
   * them: absent for a checkpoint that holds no files, and when no link was
   * written or refused.
   */
  private filesOf(
    residual: readonly RewindResidual[],
    tallies: readonly PassTally[],
  ): RewindFilesResult | undefined {
    if (this.request.checkpoint.files === undefined) return undefined;
    const sum = (part: 'unlink' | 'relink' | 'share'): number =>
      tallies.reduce((total, tally) => total + tally.links[part].done, 0);
    const files: RewindFilesResult = {
      unlinked: sum('unlink'),
      relinked: sum('relink'),
      linksUpdated: sum('share'),
      linksRefused: residual
        .filter((entry) => entry.objectApiName === FILE_LINK_OBJECT && entry.reason === 'refused')
        .reduce((total, entry) => total + entry.count, 0),
    };
    return files.unlinked + files.relinked + files.linksUpdated + files.linksRefused > 0
      ? files
      : undefined;
  }

  /**
   * The files a plan brings back from the recycle bin, and the bytes they
   * take once back: each by the size the fresh read found it in the bin
   * with, else by the size the checkpoint holds of it.
   */
  private async bringBackFiles(
    plan: RewindPlan,
    freshDir: string,
  ): Promise<{ files: number; bytes: number }> {
    const files = new RecordKeySet();
    for await (const ids of plan.bringBack.pages(FILE_OBJECT)) for (const id of ids) files.add(id);
    if (files.size === 0) return { files: 0, bytes: 0 };
    const sizes = new Map<string, number>();
    for await (const row of rowsOf(deletedSpoolOf(freshDir, FILE_OBJECT))) {
      if (typeof row.Id === 'string' && typeof row.ContentSize === 'number' && files.has(row.Id)) {
        sizes.set(keyOf(row.Id), row.ContentSize);
      }
    }
    if (sizes.size < files.size && this.request.checkpoint.files !== undefined) {
      for await (const held of heldFileDocuments(this.request.folder)) {
        if (files.has(held.Id) && !sizes.has(keyOf(held.Id)) && held.ContentSize !== null) {
          sizes.set(keyOf(held.Id), held.ContentSize);
        }
      }
    }
    return { files: files.size, bytes: [...sizes.values()].reduce((sum, size) => sum + size, 0) };
  }

  /**
   * Per object and reason, the records the rewind deleted that Undo couldn't
   * bring back, as its journal says, every pass and every rewind taken up on
   * it counted — but for one it had brought back first, which its undo leaves
   * in the bin it came from:
   *
   * - one deleted on its own before a record it points at that went too,
   *   which leaves it in the bin for good (`deletedBeforeParent`): a case
   *   before its account, live;
   * - of an object Salesforce undeletes only with its parent, any other its
   *   removal was handed: it went on its own — one that goes with its parent
   *   is never handed over.
   *
   * Counted from the passes of this call alone, a rewind taken up after a
   * stop said Undo could bring back the products the stopped pass had
   * deleted.
   */
  private undoCannotOf(read: RewindJournalRead): RewindUndoCannot[] {
    return undoCannotOfJournal(read, this.request.checkpoint.objects);
  }

  private resultOf(parts: {
    rewindId: string;
    status: RewindStatus;
    tally: Awaited<ReturnType<typeof passesTally>>;
    residual: RewindResidual[];
    writtenOver?: RewindResult['writtenOver'];
    historyUnread?: string[];
    unread: RewindDiff['unread'];
    passes: number;
    /** The requests the org had left today when the rewind began. */
    leftToday: number;
    undo?: RewindResult['undo'];
    /** The journals of the org's earlier rewinds it deleted once it ended. */
    removedJournals?: EarlierJournalRemoved[];
    /** Per object, the carriers it brought back for a moment. */
    carriers?: RewindResult['carriers'];
    /** Per object, what it made again as drafts that a stop left before their status went back. */
    draftsLeft?: RewindResult['draftsLeft'];
    /** What it did to the links between files and records. */
    files?: RewindFilesResult;
    /** Of a rewind limited to some objects, those objects, and what it left of the others. */
    scope?: RewindScope;
  }): RewindResult {
    const used = this.count.used();
    return {
      checkpointId: this.request.checkpoint.checkpointId,
      rewindId: parts.rewindId,
      status: parts.status,
      deleted: parts.tally.deleted,
      ...(parts.tally.wentAlong.length > 0 ? { wentAlong: parts.tally.wentAlong } : {}),
      ...(this.outsideWent.size > 0 ? { outsideWent: Object.fromEntries(this.outsideWent) } : {}),
      // An object whose every record given back was one brought back gave
      // nothing back that was changed since: its records are counted back.
      restored: parts.tally.restored.filter((object) => object.planned > 0),
      // An object whose every record the bin no longer gave back, each made
      // again instead, brought nothing back: its records are counted made again.
      undeleted: parts.tally.undeleted.filter((object) => object.planned > 0),
      ...(parts.tally.recreated.length > 0 ? { recreated: parts.tally.recreated } : {}),
      ...((parts.carriers ?? []).length > 0 ? { carriers: parts.carriers } : {}),
      ...((parts.draftsLeft ?? []).length > 0 ? { draftsLeft: parts.draftsLeft } : {}),
      ...(this.typedSinceStop.length > 0 ? { typedSinceStop: this.typedSinceStop } : {}),
      residual: parts.residual,
      ...((parts.writtenOver ?? []).length > 0 ? { writtenOver: parts.writtenOver } : {}),
      ...((parts.historyUnread ?? []).length > 0 ? { historyUnread: parts.historyUnread } : {}),
      ...(parts.unread.length > 0 ? { unread: [...parts.unread] } : {}),
      passes: parts.passes,
      ...(parts.undo ? { undo: parts.undo } : {}),
      ...((parts.removedJournals ?? []).length > 0
        ? { removedJournals: parts.removedJournals }
        : {}),
      ...(parts.files ? { files: parts.files } : {}),
      apiRequests: { used, leftToday: Math.max(0, parts.leftToday - used) },
      finishedAt: this.now().toISOString(),
      ...(parts.scope ? { scope: parts.scope } : {}),
    };
  }

  /** What its end could not read, of the objects it is limited to, the sets its preview named among them. */
  private unreadAtTheEnd(entries: RewindDiff['unread']): RewindDiff['unread'] {
    const unread = this.pickedOnly(entries);
    if (this.setsUnread === undefined) return unread;
    return [...unread, { objectApiName: DUPLICATE_SET_OBJECT, reason: this.setsUnread }];
  }

  /** Of what names an object each, those of the objects it is limited to: every one, when it is not. */
  private pickedOnly<T extends { objectApiName: string }>(entries: readonly T[]): T[] {
    const picked = this.picked;
    return picked === undefined
      ? [...entries]
      : entries.filter((entry) => picked.has(entry.objectApiName));
  }

  /**
   * Of a rewind limited to some objects, those objects, and the objects not
   * picked that `verify` still finds differing, with their records that do —
   * but those gone for good when the rewind began, which no rewind reaches —
   * and the links between files and records when it leaves the files out.
   * Nothing of a rewind of every object; nothing of the others' when there is
   * no read after its last pass (a rewind stopped part way).
   */
  private async scopeOf(
    verify: DiffRead | undefined,
    fresh: DiffRead,
  ): Promise<RewindScope | undefined> {
    const picked = this.picked;
    if (picked === undefined) return undefined;
    const { checkpoint } = this.request;
    const objects = checkpoint.objects
      .map(({ objectApiName }) => objectApiName)
      .filter((name) => picked.has(name));
    const differing: string[] = [];
    let records = 0;
    if (verify !== undefined) {
      const ordered = [...checkpoint.objects].sort((a, b) => a.readOrder - b.readOrder);
      for (const { objectApiName: name } of ordered) {
        if (picked.has(name)) continue;
        const goneBefore = new RecordKeySet();
        for await (const row of rowsOf(classFileOf(fresh.dir, name, 'goneForGood'))) {
          if (typeof row.Id === 'string') goneBefore.add(row.Id);
        }
        const seen = new RecordKeySet();
        for (const cls of STILL_DIFFERING) {
          for await (const row of rowsOf(classFileOf(verify.dir, name, cls))) {
            if (typeof row.Id !== 'string' || goneBefore.has(row.Id)) continue;
            seen.add(row.Id);
          }
        }
        if (seen.size > 0) {
          differing.push(name);
          records += seen.size;
        }
      }
      if (checkpoint.files !== undefined && !picked.has(FILE_OBJECT)) {
        const links = new RecordKeySet();
        for (const cls of ['linkAdded', 'linkRemoved', 'linkChanged'] as const) {
          for await (const row of rowsOf(fileLinkClassFileOf(verify.dir, cls))) {
            if (typeof row.Id === 'string') links.add(row.Id);
          }
        }
        if (links.size > 0) {
          differing.push(FILE_LINK_OBJECT);
          records += links.size;
        }
      }
    }
    return { objects, notRewound: { objects: differing, records } };
  }

  /** Add the lookups a plan leaves to those of the plans before it. */
  private async readLeftFields(plan: RewindPlan): Promise<void> {
    const left = plan.limited?.leftFields;
    if (left === undefined || left.count === 0) return;
    for await (const row of rowsOf(left.file)) {
      if (typeof row.Id !== 'string' || !Array.isArray(row.fields)) continue;
      const held = this.leftFields.get(keyOf(row.Id)) ?? new Set<string>();
      for (const field of row.fields) if (typeof field === 'string') held.add(field.toLowerCase());
      this.leftFields.set(keyOf(row.Id), held);
    }
  }

  /** Delete the folders of the reads it made, and of the preview it acted on once it went through. */
  async cleanUp(): Promise<void> {
    const dirs = [...this.ownDirs];
    if (this.ended) dirs.push(previewDirOf(this.request.folder, this.request.previewId));
    for (const dir of dirs) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  // ─── One pass ───

  /** Make one pass of the rewind: see the module's comment. */
  private async pass(
    journal: RewindJournal,
    plan: RewindPlan,
    diff: RewindDiff,
    pass: 1 | 2,
  ): Promise<PassTally> {
    const tally = new PassTally();
    this.twice.follows(plan);
    await this.readLeftFields(plan);
    const passStamps: Record<string, string> = {};
    const stamp = (stamps: Readonly<Record<string, string>>): void => {
      Object.assign(passStamps, stamps);
      this.addStamps(stamps);
    };
    const allowOf = this.allowLists(diff);
    const afterKeys = new RecordKeySet();
    for (const { objectApiName } of plan.giveBack.afterDeletes.objects) {
      const by = plan.giveBack.heldBy.find((held) => held.objectApiName === objectApiName)?.by;
      for await (const ids of plan.giveBack.afterDeletes.pages(objectApiName)) {
        for (const id of ids) afterKeys.add(id);
        // Named before anything is written: their undo gives these values
        // back before the records that held them come back.
        if (by) await journal.heldInPlace(objectApiName, by, ids);
      }
    }
    // What the records given back after the deletions hold, kept before
    // anything is written: the deletions may change it before they are read.
    await this.keepFirst(journal, plan.giveBack.afterDeletes, allowOf);

    // What the org answers is no longer in the recycle bin as the pass brings
    // it back, made again in this pass once that was accepted.
    const remake = this.request.acceptRecreate
      ? new IdSpoolWriter(join(plan.dir, `remake-${randomBytes(4).toString('hex')}`))
      : undefined;
    const sweep = async (): Promise<boolean> => {
      if (plan.bringBack.count > 0) {
        this.progress(
          'bringingBack',
          pass,
          pass === 1 ? 25 : 80,
          'Bringing back what was deleted since',
        );
        await this.bringBack(journal, plan.bringBack, plan.carriers, tally, stamp, remake);
      }
      const recreate =
        remake && remake.objects.length > 0
          ? await this.withPlanned(remake, plan.recreate)
          : plan.recreate;
      if (!tally.cancelled && !this.stopped() && recreate.count > 0) {
        this.progress(
          'recreating',
          pass,
          pass === 1 ? 32 : 81,
          'Making again what the recycle bin no longer holds',
        );
        await this.recreate(journal, recreate, tally);
      } else if (recreate.count > 0) {
        for (const { objectApiName, count } of recreate.objects) {
          tally.recreate({ ...emptyRecreated(objectApiName), planned: count, notReached: count });
        }
        tally.cancelled = true;
      }
      if (!tally.cancelled && !this.stopped() && plan.giveBack.beforeDeletes.count > 0) {
        this.progress(
          'givingBack',
          pass,
          pass === 1 ? 40 : 82,
          'Giving back what was changed since',
        );
        await this.giveBack(
          journal,
          plan,
          plan.giveBack.beforeDeletes,
          'before',
          allowOf,
          afterKeys,
          tally,
          stamp,
        );
      }
      return tally.wrote;
    };

    let outcome: RunRemovalOutcome | undefined;
    if (plan.deletes.spool.count > 0) {
      this.progress('deleting', pass, pass === 1 ? 55 : 85, 'Deleting what was created since');
      // Named before the removal is handed them: what the rewind deletes
      // before a record it points at, beside that record, for what its
      // result says Undo couldn't bring back.
      for (const { objectApiName, file } of plan.beforeParent) {
        const pairs: Array<{ id: string; parent: string }> = [];
        for await (const row of rowsOf(file)) {
          const parents = Array.isArray(row.parents) ? row.parents : [];
          for (const parent of parents) {
            if (typeof row.Id === 'string' && typeof parent === 'string') {
              pairs.push({ id: row.Id, parent });
            }
          }
          if (pairs.length >= IDS_PER_LINE) {
            await journal.beforeParent(objectApiName, pairs.splice(0));
          }
        }
        if (pairs.length > 0) await journal.beforeParent(objectApiName, pairs);
      }
      const planned = await this.withSets(plan);
      const { scope } = this.request.checkpoint;
      const taken = { ...this.request, org: this.org, recreate: plan.recreate };
      const deletes = pass === 1 ? await withoutTheirsOf(planned, taken) : planned;
      // What waits for the next pass, which this one then calls for.
      if (deletes !== planned) tally.wrote = true;
      const outsideGoes = scope.mode !== 'picked' || this.request.acceptOutside;
      const { org, begun, notes } = this;
      const twice = await this.twice.among(deletes, plan.bringBack, { org, begun, notes });
      await journal.deleting(deletes, outsideAlongOf(diff, plan, outsideGoes), twice);
      // What goes with a record the removal is handed, named beside it before
      // the removal goes: its undo counts it brought back with that record.
      // Unnamed, an undo of a rewind that sent one account of six said it
      // brought back one record.
      for (const { objectApiName, file } of plan.along) {
        const pairs: Array<{ id: string; parent: string }> = [];
        for await (const row of rowsOf(file)) {
          if (typeof row.Id === 'string' && typeof row.parent === 'string') {
            pairs.push({ id: row.Id, parent: row.parent });
          }
          if (pairs.length >= IDS_PER_LINE)
            await journal.goingAlong(objectApiName, pairs.splice(0));
        }
        if (pairs.length > 0) await journal.goingAlong(objectApiName, pairs);
      }
      const removalStamps = { ...this.stamps, ...plan.removal.removalStamps };
      const spans = [...this.spans, ...(plan.removal.removalSpans ?? [])].filter(
        (span, at, all) =>
          all.findIndex((other) => JSON.stringify(other) === JSON.stringify(span)) === at,
      );
      // What came back with a carrier, and what goes with a parent this pass
      // deletes, goes with it, unless someone changed it since a write of the
      // rewind dated it: older than T1, what a carrier took along of the
      // checkpoint would otherwise keep it — its give-back refused, it still
      // hangs from it — and the rewind would leave in the org a record the
      // user had deleted.
      const goesWithParent = (row: Readonly<Record<string, unknown>>, runEnd: number): boolean => {
        if (typeof row.Id !== 'string') return false;
        if (!this.carried.has(row.Id) && !plan.goesAlong.has(row.Id)) return false;
        const modified = dateMs(row.LastModifiedDate ?? row.SystemModstamp);
        return modified <= runEnd || modified <= (this.stampOf.get(keyOf(row.Id)) ?? Number.NaN);
      };
      outcome = await removeRunRecords(this.org, deletes, {
        splitting: this.splitting,
        runStartedAt: plan.removal.runStartedAt,
        runEndedAt: plan.removal.runEndedAt,
        includeChanged: plan.removal.includeChanged,
        // The plan read what hangs from what it deletes, and what outside the
        // checkpoint goes along was accepted: see `alongAccepted`.
        alongAccepted: true,
        ...(Object.keys(removalStamps).length > 0 ? { removalStamps } : {}),
        ...(spans.length > 0 ? { removalSpans: spans } : {}),
        ...(this.carried.size + plan.carriers.size + plan.goesAlong.size > 0
          ? { goesWithParent }
          : {}),
        ...(plan.alongToDraft.spool.count > 0 ? { alongToDraft: plan.alongToDraft } : {}),
        ...(this.others ? { ahead: this.others.ahead } : {}),
        ...(plan.bringBack.count + plan.recreate.count + plan.giveBack.beforeDeletes.count > 0
          ? { sweep }
          : {}),
        ...(this.deps.onUndeletable ? { onUndeletable: this.deps.onUndeletable } : {}),
        ...(this.signal ? { signal: this.signal } : {}),
        onKept: (_, id, { by }) => this.early?.keptFor(id, by, this.owners),
        onProgress: (settled, total, objectApiName) =>
          this.progress(
            'deleting',
            pass,
            pass === 1 ? 55 : 85,
            `Deleting ${objectApiName}: ${settled} / ${total}`,
          ),
      });
      await journal.deleted(outcome);
      for await (const { objectApiName, ids } of outcome.left()) {
        tally.leftBy('removal', objectApiName, ids);
      }
      for (const { objectApiName, id, reason } of outcome.refusals?.() ?? []) {
        tally.refusedWhole.add('removal', objectApiName, id, reason);
      }
      // What went to the bin with a record the removal deleted is deleted
      // too, never sent: left out, a rewind that sent an account said one
      // record deleted where its contacts had gone with it.
      const leftSets = [...tally.left.removal.values()];
      const stays = (id: string): boolean => leftSets.some((left) => left.has(id));
      tally.goneAlong(await wentAlongOf(plan.along, stays));
      await addOutsideWent(this.outsideWent, rowsOf(plan.outsideAlong), stays);
      tally.delete(outcome.objects);
      if (outcome.cancelled) tally.cancelled = true;
      if (outcome.objects.some((object) => object.deleted > 0) || outcome.span) tally.wrote = true;
      stamp(outcome.stamps);
      if (outcome.span) this.spans.push(outcome.span);
    } else if (!this.stopped()) {
      await sweep();
    } else {
      tally.cancelled = true;
    }

    if (!tally.cancelled && !this.stopped() && plan.giveBack.afterDeletes.count > 0) {
      this.progress(
        'givingBack',
        pass,
        pass === 1 ? 65 : 88,
        'Giving back what the deleted records held in place',
      );
      await this.giveBack(
        journal,
        plan,
        plan.giveBack.afterDeletes,
        'after',
        allowOf,
        afterKeys,
        tally,
        stamp,
      );
    }
    // The links neither the deletions nor the bring-back write, once both
    // ends of each are where the checkpoint holds them.
    if (!tally.cancelled && !this.stopped() && linkWrites(plan) > 0) {
      this.progress(
        'givingBack',
        pass,
        pass === 1 ? 68 : 89,
        'Putting back the links between files and records',
      );
      await this.writeLinks(journal, plan, tally);
    }
    if (this.stopped()) tally.cancelled = true;
    await journal.removal({
      removalStamps: passStamps,
      removalSpans: outcome?.span ? [outcome.span] : [],
    });
    return tally;
  }

  /**
   * `deletes` with the duplicate record sets its preview named that the org's
   * rules made of what this pass deletes, read again now — still naming its
   * records, those its removal is handed and those that go with a parent it
   * deletes, beside one other record at most —, before them
   * (`rewindDuplicateSets.ts`). Read by what the removal is handed alone, the
   * set of contacts that went with the accounts a run had made them under
   * stayed, empty, though the preview had named it. Nothing is read when the
   * preview named none, or when an earlier pass handed its removal every one.
   * Sets its user may not delete are left, and said once it is through:
   * handed to the removal, they would stop its deletes.
   */
  private async withSets(plan: RewindPlan): Promise<RunRecords> {
    const deletes = plan.deletes;
    if (this.confirmedSets.size === 0) return deletes;
    const sets = (
      await rewindDuplicateSets(
        this.org,
        { has: (key) => deletes.has(key) || plan.goesAlong.has(key) },
        {
          takenAt: this.request.checkpoint.takenAt,
          readAt: new Date(this.before + ORG_DATE_GRAIN_MS).toISOString(),
        },
        (reason) => (this.setsUnread = reason),
      )
    ).filter((set) => this.confirmedSets.has(keyOf(set.id)));
    if (sets.length === 0) return deletes;
    let deletable: boolean;
    try {
      const described = (await this.org.describe(DUPLICATE_SET_OBJECT)) as
        | { deletable?: unknown }
        | undefined;
      deletable = described?.deletable !== false;
    } catch (err: unknown) {
      if (mayPassByTheNextRun(err)) {
        this.setsUnread = extractErrorMessage(err);
        return deletes;
      }
      deletable = false;
    }
    const handed = new Set(sets.map((set) => keyOf(set.id)));
    this.confirmedSets = new Set([...this.confirmedSets].filter((key) => !handed.has(key)));
    if (!deletable) {
      for (const key of handed) this.setsRefused.add(key);
      return deletes;
    }
    return withDuplicateSets(
      deletes,
      sets.map((set) => set.id),
    );
  }

  /**
   * The duplicate record sets its preview named that no pass took, as its end
   * says them beside what it deleted: read again by id, those still in the
   * org, each with why — its user may not delete them; the records they
   * report alike are still there; or they report nothing any more, which no
   * rewind takes. Nothing is read when every one was taken. A read that fails
   * is said in its notes.
   */
  private async setsLeft(): Promise<ForgeUndoObjectResult | undefined> {
    const keys = [...new Set([...this.confirmedSets, ...this.setsRefused])];
    if (keys.length === 0) return undefined;
    let left: Array<{ id: string; items: number }>;
    try {
      left = await setsLeftOf(this.org, keys);
    } catch (err: unknown) {
      this.notes.push(
        `Whether the ${DUPLICATE_SET_OBJECT} records its preview named are still in ` +
          `${this.request.orgName} could not be read (${extractErrorMessage(err)}).`,
      );
      if (mayPassByTheNextRun(err)) this.setsUnread = extractErrorMessage(err);
      return undefined;
    }
    if (left.length === 0) {
      this.setsUnread = undefined;
      return undefined;
    }
    const refused = left.filter((set) => this.setsRefused.has(keyOf(set.id))).length;
    const reporting = left.filter(
      (set) => !this.setsRefused.has(keyOf(set.id)) && set.items >= 2,
    ).length;
    const empty = left.length - refused - reporting;
    return {
      objectApiName: DUPLICATE_SET_OBJECT,
      planned: left.length,
      deleted: 0,
      alreadyGone: 0,
      keptChanged: 0,
      keptDependents: reporting + empty,
      refused,
      heldBy: [],
      heldUnread: 0,
      unchecked: [],
      reasons: [
        ...(refused > 0
          ? [`${this.request.username} may not delete ${DUPLICATE_SET_OBJECT} records`]
          : []),
        ...(reporting > 0 ? ['they still report records alike that this rewind keeps'] : []),
        ...(empty > 0
          ? [
              'they report nothing any more, and no rewind takes an empty set: delete them in ' +
                `${this.request.orgName}, from the Duplicate Record Sets tab`,
            ]
          : []),
      ],
    };
  }

  /**
   * Write the links of a pass's plan on their own, each call named in the
   * journal before it goes and once it answered: the links added since
   * removed — and those of a file kept for what it is shared with outside the
   * checkpoint, to the records it holds that stay —, the checkpoint's removed
   * since inserted again, to the records' Ids now, the sharing that changed
   * since given back. See `fileLinksWrite.ts`.
   */
  private async writeLinks(
    journal: RewindJournal,
    plan: RewindPlan,
    tally: PassTally,
  ): Promise<void> {
    const stopped = (): boolean => this.stopped();
    const wrote = async (done: number): Promise<void> => {
      if (done === 0) return;
      tally.wrote = true;
      await journal.wrote(this.clock.aheadMs());
    };
    const unlink = await linksIn(plan.links.unlink.file, 'linkAdded');
    const named = new Set(unlink.map((link) => keyOf(link.Id)));
    for (const link of await this.heldLinksOf(plan.links.unlinkFrom, plan)) {
      if (!named.has(keyOf(link.Id))) unlink.push(link);
    }
    tally.links.unlink = await removeFileLinks(this.org, unlink, {
      before: (links) => journal.unlinking(links),
      after: async ({ done, left }) => {
        if (left.length > 0) await journal.unlinkLeft(left);
        await wrote(done.length);
      },
      stopped,
    });
    if (tally.links.unlink.cancelled) tally.cancelled = true;

    if (!tally.cancelled && plan.links.relink.count > 0) {
      const made = await Recreated.read(this.request.folder);
      tally.links.relink = await insertFileLinks(
        this.org,
        await linksIn(plan.links.relink.file, 'linkRemoved'),
        {
          after: async ({ made: pairs }) => {
            if (pairs.length > 0) await journal.relinked(pairs);
            await wrote(pairs.length);
          },
          stopped,
        },
        (id) => made.currentOf(keyOf(id)) ?? id,
      );
      if (tally.links.relink.cancelled) tally.cancelled = true;
    }

    if (!tally.cancelled && plan.links.share.count > 0) {
      const changed = await changedLinksIn(plan.links.share.file);
      const nowOf = new Map(changed.map((link) => [keyOf(link.Id), link.now]));
      tally.links.share = await shareFileLinks(this.org, changed, {
        // What each update writes over, kept first: the sharing it has now.
        before: (links) =>
          journal.linksUpdating(
            links.map((link) => ({ ...link, ...(nowOf.get(keyOf(link.Id)) ?? {}) })),
          ),
        after: async ({ done, left }) => {
          if (left.length > 0) await journal.linksUpdateLeft(left);
          await wrote(done.length);
        },
        stopped,
      });
      if (tally.links.share.cancelled) tally.cancelled = true;
    }
  }

  /**
   * The links of the files `spool` names to the records of the checkpoint
   * that stay, read from the org by the files' ids: those of files kept for
   * what they are shared with outside a checkpoint of picked objects. A link
   * to a record the pass deletes goes with that record.
   */
  private async heldLinksOf(spool: IdSpool, plan: RewindPlan): Promise<FileLinkLine[]> {
    if (spool.count === 0) return [];
    const global = keyPrefixesSchema.safeParse(await this.describeGlobal());
    const prefixes = heldPrefixesOf(
      global.success ? global.data.sobjects : [],
      this.request.checkpoint.objects.map(({ objectApiName }) => objectApiName),
    );
    const links: FileLinkLine[] = [];
    for await (const ids of spool.pages(FILE_OBJECT, FILE_IDS_PER_READ)) {
      for (const list of idLists(ids, FILE_IDS_PER_READ)) {
        let page: CountedPage = await this.org.query(
          `SELECT ${FILE_LINK_COLUMNS.join(', ')} FROM ${FILE_LINK_OBJECT} ` +
            `WHERE ContentDocumentId IN (${list})`,
        );
        for (;;) {
          for (const row of page.records) {
            const link = fileLinkLineSchema.safeParse(row);
            if (!link.success || anchorOf(link.data, prefixes) === undefined) continue;
            if (plan.deletes.has(keyOf(link.data.LinkedEntityId))) continue;
            links.push(link.data);
          }
          if (page.done || !page.nextRecordsUrl) break;
          page = await this.org.queryMore(page.nextRecordsUrl);
        }
      }
    }
    return links;
  }

  /**
   * Per object, the fields its records may be given back: those the
   * checkpoint compares, less those the read the pass acts on says the org has
   * lost since or hides now.
   */
  private allowLists(diff: RewindDiff): (objectApiName: string) => string[] {
    const notCompared = new Map(
      diff.objects.map((object) => [
        object.objectApiName,
        new Set(object.notCompared.map((field) => field.toLowerCase())),
      ]),
    );
    const byName = new Map(
      this.request.checkpoint.objects.map((object) => [object.objectApiName, object]),
    );
    return (objectApiName) => {
      const object = byName.get(objectApiName);
      const gone = notCompared.get(objectApiName);
      return comparedFields(
        objectApiName,
        object?.fields ?? [],
        this.request.checkpoint.ignoredFields,
      ).filter((field) => !gone?.has(field.toLowerCase()));
    };
  }

  /**
   * Keep, in the journal, what the records of `spool` hold now of the fields
   * they may be given back, before the pass writes anything: Undo gives back
   * the values kept first. A read that fails is said, and those records keep
   * what their give-back reads just before it writes.
   */
  private async keepFirst(
    journal: RewindJournal,
    spool: IdSpool,
    allowOf: (objectApiName: string) => string[],
  ): Promise<void> {
    for (const { objectApiName } of spool.objects) {
      const fields = allowOf(objectApiName);
      if (fields.length === 0) continue;
      const object = assertSoqlIdentifier(objectApiName);
      const held = this.request.checkpoint.objects.find(
        (each) => each.objectApiName === objectApiName,
      );
      const person = held?.fields.some((field) => field === PERSON_ACCOUNT_FLAG) === true;
      const columns = [
        'Id',
        ...fields.map(assertSoqlIdentifier),
        ...(person ? [PERSON_ACCOUNT_FLAG] : []),
      ];
      const read = async (statement: string): Promise<OrgRow[]> =>
        (await this.org.query(statement)).records;
      try {
        for await (const ids of spool.pages(objectApiName)) {
          for (const list of idLists(ids, RECORDS_PER_CALL)) {
            if (this.stopped()) return;
            const rows = await readColumnsApart(
              `SELECT ${columns.join(', ')} FROM ${object} WHERE Id IN (${list})`,
              read,
            );
            const values = rows.map((row) => rowToWriteBack(objectApiName, row, fields));
            if (values.length > 0) await journal.keep(objectApiName, values);
          }
        }
      } catch (err: unknown) {
        if (err instanceof OrgReadStopped) return;
        this.notes.push(
          `What the ${objectApiName} records given back after the deletions held could not be kept ` +
            `before the rewind wrote (${extractErrorMessage(err)}): Undo gives them back what they held ` +
            'once the deletions were through.',
        );
      }
    }
  }

  /**
   * The children of an object's records that come back with them: every
   * relationship it deletes along, but to an object the org does not query.
   * An account's contacts, in an org with person accounts — its describe
   * lists the flag — are read with it.
   */
  private async cascadesOf(objectApiName: string): Promise<Cascade[]> {
    const parsed = checkpointDescribeSchema.safeParse(await this.kept.describeOf(objectApiName));
    if (!parsed.success) throw new Error(`The org gave no describe of ${objectApiName}.`);
    const persons =
      objectApiName === ACCOUNT &&
      parsed.data.fields.some((field) => field.name === PERSON_ACCOUNT_FLAG);
    const cascading = (parsed.data.childRelationships ?? []).filter(
      (relation) => relation.cascadeDelete === true,
    );
    if (cascading.length === 0) return [];
    const unqueried = await this.unqueriedObjects();
    return cascading
      .filter((relation) => !unqueried.has(relation.childSObject))
      .map((relation) => ({
        child: relation.childSObject,
        field: relation.field,
        ...(persons && relation.childSObject === CONTACT && relation.field === 'AccountId'
          ? { persons: true as const }
          : {}),
      }));
  }

  /**
   * The objects the org does not query, by name, as its global describe says
   * (`queryable: false`): described once, as the first record with children
   * comes back, unless a read of the rewind described them already.
   *
   * Such an object is a view over other records — ActivityHistory,
   * OpenActivity, NoteAndAttachment, CombinedAttachment,
   * AttachedContentDocument — listed among the children an account or a
   * contact deletes along, whose records live, and come back, as tasks,
   * events, notes and files. A read of one is refused
   * (`INVALID_TYPE_FOR_OPERATION`), and a live rewind warned for each, under
   * every record it brought back, that Undo might not send back what came
   * back with it. A describe the org does not give leaves every object read.
   */
  private unqueriedObjects(): Promise<ReadonlySet<string>> {
    this.unqueried ??= this.describeGlobal().then(
      (body) => {
        const parsed = globalObjectsSchema.safeParse(body);
        if (!parsed.success) return new Set<string>();
        return new Set(
          parsed.data.sobjects
            .filter((object) => object.queryable === false)
            .map((object) => object.name),
        );
      },
      () => {
        // Asked again by the next read that needs it, never held failed.
        this.global = undefined;
        return new Set<string>();
      },
    );
    return this.unqueried;
  }

  /**
   * The fields a record of `objectApiName` is made again with, as its
   * describe says now (`insertFieldsFrom`).
   *
   * @throws When the org would not describe it.
   */
  private async insertFieldsOf(objectApiName: string): Promise<InsertFields> {
    const parsed = checkpointDescribeSchema.safeParse(await this.kept.describeOf(objectApiName));
    if (!parsed.success) throw new Error(`The org gave no describe of ${objectApiName}.`);
    const held = this.request.checkpoint.objects.find(
      (object) => object.objectApiName === objectApiName,
    );
    const { ignoredFields } = this.request.checkpoint;
    return insertFieldsFrom(objectApiName, held?.fields ?? [], ignoredFields, parsed.data);
  }

  /**
   * What a pass makes again: what the org answered is no longer in the
   * recycle bin as it brought it back, written to `remake`, and what its plan
   * counted to make again, each record once, parents first as the plan's are.
   */
  private async withPlanned(remake: IdSpoolWriter, planned: IdSpool): Promise<IdSpool> {
    for (const { objectApiName } of planned.objects) {
      for await (const ids of planned.pages(objectApiName)) {
        for (const id of ids) await remake.add(objectApiName, id);
      }
    }
    const readOrder = new Map(
      this.request.checkpoint.objects.map((object) => [object.objectApiName, object.readOrder]),
    );
    // The checkpoint reads children first: made again, parents go first.
    return remake.finish((objects) =>
      [...objects].sort(
        (a, b) => (readOrder.get(b.objectApiName) ?? 0) - (readOrder.get(a.objectApiName) ?? 0),
      ),
    );
  }

  /**
   * Make again what the recycle bin no longer gives back, parents first, from
   * the snapshot's values, 200 an insert: see the module's comment. A lookup
   * to a record still to be made — one later in the order, or of the same
   * object — goes empty, and is filled in once both are made.
   */
  private async recreate(journal: RewindJournal, spool: IdSpool, tally: PassTally): Promise<void> {
    const { checkpoint, folder } = this.request;
    /** By key, the records of the plan, by the Ids the reads name them by. */
    const planned = new RecordKeySet();
    for (const { objectApiName } of spool.objects) {
      for await (const ids of spool.pages(objectApiName)) for (const id of ids) planned.add(id);
    }
    let made = await Recreated.read(folder);
    const notMade = new NotMadeAgain(this.notes);
    /** The keys the checkpoint holds the records made by this pass by. */
    const madeNow = new Set<string>();
    /** The key the checkpoint holds a record by, whichever Id names it. */
    const heldKeyOf = (id: string): string => made.originalOf(id.slice(0, 15)) ?? id.slice(0, 15);
    /** Lookups left empty for a record not made yet, by the keys the checkpoint holds both by. */
    const owed: Array<{ objectApiName: string; from: string; field: string; target: string }> = [];
    /** Records made as drafts, by object: their new Id, and the status the checkpoint holds. */
    const owedStatus = new Map<string, OwedValues[]>();
    const clock = new OrgClock(this.org);
    const isNew = (id: string): boolean => madeNow.has(heldKeyOf(id));
    const { org, begun } = this;
    const remaking = { org, begun, folder, checkpoint, spool, planned, made };
    const emails = await EmailsMadeAgain.read(remaking);
    for (const { objectApiName, count, pages } of emails.turns) {
      if (tally.cancelled || this.stopped()) {
        tally.recreate({ ...emptyRecreated(objectApiName), planned: count, notReached: count });
        tally.cancelled = true;
        continue;
      }
      let insert: InsertFields;
      const people: RecreatedPair[] = [];
      try {
        insert = await this.insertFieldsOf(objectApiName);
      } catch (err: unknown) {
        if (err instanceof OrgReadStopped) {
          tally.cancelled = true;
          tally.recreate({ ...emptyRecreated(objectApiName), planned: count, notReached: count });
          continue;
        }
        const reason = extractErrorMessage(err);
        tally.recreate({
          ...emptyRecreated(objectApiName),
          planned: count,
          refused: count,
          reasons: [reason],
        });
        for await (const ids of pages()) tally.leftBy('recreate', objectApiName, ids, reason);
        continue;
      }
      // Past Draft, a record of an object with a status lifecycle is refused
      // as it is made — an activated order made again was, live: "for a new
      // or cloned order, choose Draft" — and its products after it, for want
      // of it. Made at the org's Draft status, as Forge writes one, it gets
      // the status the checkpoint holds back once the rows under it are made.
      const status = insert.fields.find((field) => field.toLowerCase() === 'status');
      const lifecycle = status !== undefined ? await this.lifecycleOf(objectApiName) : undefined;
      for await (const ids of pages(SNAPSHOT_CHUNK_IDS)) {
        if (tally.cancelled || this.stopped()) {
          tally.recreate({
            ...emptyRecreated(objectApiName),
            planned: ids.length,
            notReached: ids.length,
          });
          tally.cancelled = true;
          continue;
        }
        // Read with what is made so far: a lookup to a record made before
        // this one names its new Id.
        const index = await SnapshotIndex.read(folder, checkpoint.snapshotId, objectApiName, made);
        const rows: OrgRow[] = [];
        const batches = await index
          .chunk(ids)
          .batches(checkpoint.snapshotId, objectApiName, RECORDS_PER_CALL);
        for await (const batch of batches ?? []) rows.push(...batch);
        const result = { ...emptyRecreated(objectApiName), planned: ids.length };
        const found = new RecordKeySet();
        for (const row of rows) if (typeof row.Id === 'string') found.add(row.Id);
        const missing = ids.filter((id) => !found.has(id));
        if (missing.length > 0) {
          result.refused += missing.length;
          const why = 'The checkpoint holds no values of it.';
          addReason(result.reasons, why);
          tally.leftBy('recreate', objectApiName, missing, why);
        }
        result.planned -= notMade.takeOut(objectApiName, rows);
        for (let at = 0; at < rows.length; at += RECORDS_PER_CALL) {
          if (this.stopped()) {
            const left = rows.length - at;
            result.notReached = (result.notReached ?? 0) + left;
            tally.leftBy(
              'recreate',
              objectApiName,
              rows.slice(at).map((row) => String(row.Id)),
            );
            tally.cancelled = true;
            break;
          }
          const batch = rows.slice(at, at + RECORDS_PER_CALL);
          const from = batch.map((row) => index.snapshotIdOf(String(row.Id)));
          /** The status each record made as a draft is owed, by its place in the batch. */
          const drafts = new Map<number, readonly [draft: string, status: string]>();
          const records = batch.map((row, place) => {
            const written = rowToWriteBack(objectApiName, row, insert.fields);
            delete written.Id;
            emails.leaveOut(objectApiName, from[place], written);
            Object.assign(
              written,
              madeUpFor(objectApiName, row, insert.required, this.maskedAside),
            );
            const draft =
              status !== undefined && lifecycle
                ? draftStartOf(written[status], lifecycle)
                : undefined;
            if (status !== undefined && draft !== undefined) {
              drafts.set(place, [draft, String(written[status])]);
              written[status] = draft;
            }
            // Named by a record the rewind leaves deleted, which the org refuses: made without it.
            withoutLeft(written, this.leftFields.get(keyOf(from[place])));
            for (const field of insert.lookups) {
              const target = written[field];
              if (typeof target !== 'string' || target.length < 15 || !planned.has(target)) {
                continue;
              }
              const held = heldKeyOf(target);
              // Made by an insert since this page was read: its new Id.
              const now = madeNow.has(held) ? made.currentOf(held) : undefined;
              if (now !== undefined) {
                written[field] = now;
                continue;
              }
              // Named by a record of the plan not made yet: empty for now.
              owed.push({ objectApiName, from: from[place].slice(0, 15), field, target: held });
              written[field] = null;
            }
            return written;
          });
          // What the platform wrote with a record made before is there already.
          const theirs =
            (await emails.recordsOf(objectApiName, { from, rows: batch, records }, made, isNew)) ??
            (await platformRecordsOf(this.org, objectApiName, records, made, begun, emails));
          if (theirs.unread !== undefined) addReason(result.reasons, theirs.unread);
          const answers = await theirs.create(this.org, from, journal);
          const pairs: RecreatedPair[] = [];
          batch.forEach((row, place) => {
            const answer = answers[place];
            if (answer?.success === true && typeof answer.id === 'string') {
              pairs.push({ objectApiName, from: from[place], to: answer.id });
              for (const said of madeWithoutWords(objectApiName, answer)) {
                addReason(result.reasons, said);
              }
              const without = madeAgainWithout(objectApiName, answer);
              tally.leftBy('restore', objectApiName, without?.keys() ?? []);
              tally.refusedValues.add(objectApiName, without);
              addMadeWithout(result, madeWithout(objectApiName, row, insert, this.maskedAside));
              if (objectApiName === ACCOUNT && isPersonAccountRow(row)) {
                people.push({ objectApiName, from: from[place], to: answer.id });
              }
              const owes = drafts.get(place);
              if (status !== undefined && owes !== undefined) {
                const of = owedStatus.get(objectApiName) ?? [];
                of.push({
                  id: answer.id,
                  values: { [status]: owes[1] },
                  left: { [status]: owes[0] },
                });
                owedStatus.set(objectApiName, of);
              }
              return;
            }
            result.refused++;
            const why = answer?.error ?? 'The org gave no answer for it.';
            addReason(result.reasons, why);
            tally.leftBy('recreate', objectApiName, [String(row.Id)], why);
          });
          if (pairs.length > 0) {
            // Beside the checkpoint first, then in the journal: read again,
            // the checkpoint names them by their new Ids from now on.
            await Recreated.add(folder, pairs);
            await journal.recreated(objectApiName, theirs.journaled(pairs));
            await journal.wrote(this.clock.aheadMs());
            tally.wrote = true;
            result.created += pairs.length;
            for (const pair of pairs) madeNow.add(pair.from.slice(0, 15));
            made = await Recreated.read(folder);
          }
          const lost = answers.find((answer) => answer?.lost !== undefined)?.lost;
          if (lost) throw lost;
          for (const refused of await theirs.giveValues(
            this.org,
            insert.updateable,
            isNew,
            clock,
          )) {
            addReason(result.reasons, refused);
          }
        }
        tally.recreate(result);
      }
      made = await withPersonContacts(this.org, folder, checkpoint, people, made, this.notes);
    }
    this.notes.push(...emails.notes(made));
    await this.fillOwed(owed, made, madeNow, clock, tally);
    await this.giveStatusesBack(owedStatus, clock, tally);
  }

  /**
   * The org's statuses of an object with a status lifecycle and their
   * categories, read once a rewind — or nothing, for an object with none, or
   * when the org will not say which statuses are drafts: its records are then
   * made as the checkpoint holds them, and the org says what it refuses.
   */
  private lifecycleOf(objectApiName: string): Promise<StatusCategories | undefined> {
    const lifecycle = STATUS_LIFECYCLES[objectApiName];
    if (lifecycle === undefined) return Promise.resolve(undefined);
    let read = this.lifecycles.get(objectApiName);
    if (!read) {
      read = statusCategories(async (soql) => (await this.org.query(soql)).records, lifecycle);
      this.lifecycles.set(objectApiName, read);
    }
    return read;
  }

  /**
   * Give the records made again as drafts the status the checkpoint holds,
   * once the pass made every record under them, 200 an update: an order takes
   * its products only as a draft. One the org refuses is said in its object's
   * result, made again but left a draft. Those a stop leaves before their
   * update are named, drafts (`draftsLeft`): a stopped rewind said it made
   * an activated order again, and not that it stayed a draft.
   */
  private async giveStatusesBack(
    owed: ReadonlyMap<string, readonly OwedValues[]>,
    clock: OrgClock,
    tally: PassTally,
  ): Promise<void> {
    const objects = [...owed];
    for (const [place, [objectApiName, records]] of objects.entries()) {
      for (let at = 0; at < records.length; at += RECORDS_PER_CALL) {
        if (this.stopped()) {
          const left = [[objectApiName, records.slice(at)] as const, ...objects.slice(place + 1)];
          for (const [name, drafts] of left) {
            if (drafts.length === 0) continue;
            tally.draftsLeft.set(name, [
              ...(tally.draftsLeft.get(name) ?? []),
              ...drafts.map(({ id }) => id),
            ]);
          }
          return;
        }
        const batch = records.slice(at, at + RECORDS_PER_CALL);
        const result = tally.recreated.get(objectApiName);
        const said = await giveOwedValues(this.org, objectApiName, 'status', batch, clock);
        said.forEach((why, place) => {
          if (why === undefined) return;
          if (result) addReason(result.reasons, why);
          tally.leftBy('recreate', objectApiName, [batch[place].id], why);
        });
      }
    }
  }

  /**
   * Fill in the lookups a record was made again without, for a record made
   * after it: once both are made, 200 an update. One the org refuses is said
   * in the record's result.
   */
  private async fillOwed(
    owed: ReadonlyArray<{ objectApiName: string; from: string; field: string; target: string }>,
    made: Recreated,
    madeNow: ReadonlySet<string>,
    clock: OrgClock,
    tally: PassTally,
  ): Promise<void> {
    const byObject = new Map<string, Map<string, OwedValues>>();
    for (const { objectApiName, from, field, target } of owed) {
      if (!madeNow.has(from) || !madeNow.has(target)) continue;
      const id = made.currentOf(from);
      const to = made.currentOf(target);
      if (id === undefined || to === undefined) continue;
      const updates = byObject.get(objectApiName) ?? new Map<string, OwedValues>();
      const { values, left } = updates.get(id) ?? {};
      updates.set(id, { id, values: { ...values, [field]: to }, left: { ...left, [field]: null } });
      byObject.set(objectApiName, updates);
    }
    for (const [objectApiName, updates] of byObject) {
      const records = [...updates.values()];
      for (let at = 0; at < records.length; at += RECORDS_PER_CALL) {
        if (this.stopped()) return;
        const batch = records.slice(at, at + RECORDS_PER_CALL);
        const result = tally.recreated.get(objectApiName);
        const said = await giveOwedValues(this.org, objectApiName, 'lookup', batch, clock);
        said.forEach((why, place) => {
          if (why === undefined) return;
          if (result) addReason(result.reasons, why);
          tally.leftBy('recreate', objectApiName, [batch[place].id], why);
        });
      }
    }
  }

  /**
   * Bring back what was deleted since, parents first, a page of 2,000 ids at
   * a time: before each batch, the children the bin holds of its records are
   * named in the journal; after it, what the undelete left on them is read,
   * and what it refused named, with what was to come back with it.
   * What the org answers is no longer in the bin goes to `remake`, given, or
   * is left (`settleGone`). The carriers of a page go in batches of their
   * own, named as carriers, and what comes back with them named beside the
   * record it hangs from itself: the second pass deletes them again, and
   * their undo leaves in the bin what went back there with them.
   */
  private async bringBack(
    journal: RewindJournal,
    spool: IdSpool,
    carriers: RecordKeySet,
    tally: PassTally,
    stamp: (stamps: Readonly<Record<string, string>>) => void,
    remake: IdSpoolWriter | undefined,
  ): Promise<void> {
    // Read without the stop: a batch's children are named whole, or the batch is not sent.
    const children = compositeReader(this.org);
    const makesAgain = this.makesAgain();
    for (const { objectApiName, count } of spool.objects) {
      if (tally.cancelled || this.stopped()) {
        tally.undelete({ ...emptyUndelete(objectApiName), planned: count, notReached: count });
        tally.cancelled = true;
        continue;
      }
      let cascades: Cascade[];
      try {
        cascades = await this.cascadesOf(objectApiName);
      } catch (err: unknown) {
        cascades = [];
        this.notes.push(
          `The records that come back with ${objectApiName} could not be told ` +
            `(${extractErrorMessage(err)}): Undo may not send those ${objectApiName} records back to ` +
            'the recycle bin.',
        );
      }
      const pages = async function* (): AsyncGenerator<{ ids: string[]; asCarriers: boolean }> {
        for await (const page of spool.pages(objectApiName, SNAPSHOT_CHUNK_IDS)) {
          const carried = page.filter((id) => carriers.has(id));
          if (carried.length > 0) yield { ids: carried, asCarriers: true };
          const rest = carried.length > 0 ? page.filter((id) => !carriers.has(id)) : page;
          if (rest.length > 0) yield { ids: rest, asCarriers: false };
        }
      };
      for await (const { ids, asCarriers } of pages()) {
        if (tally.cancelled || this.stopped()) {
          tally.undelete({
            ...emptyUndelete(objectApiName),
            planned: ids.length,
            notReached: ids.length,
          });
          tally.cancelled = true;
          continue;
        }
        const named = journal.bringingBack([{ objectApiName, ids }], this.count.undelete, {
          carriers: asCarriers,
        });
        /** By key, the records the org answered are not in the bin, each with what was named under it. */
        const answeredGone = new Map<string, ChildRecord[]>();
        /** By key, the records the org refused to bring back, each with what was named under it. */
        const refused = new Map<string, { id: string; under: readonly ChildRecord[] }>();
        const call: UndeleteCall = async (batch) => {
          const { byParent, under } = await this.nameChildren(
            journal,
            children,
            cascades,
            objectApiName,
            batch,
            asCarriers,
          );
          const along = [...byParent.values()].flat();
          if (along.length > 0) await this.deps.alongside?.(along);
          const answer = await bringingBack(this.others, objectApiName, () => named(batch));
          const { org, notes } = this;
          stamp(await undeleteStamps({ org, notes }, objectApiName, batch, byParent));
          for (const id of answeredNotInBin(answer, batch)) {
            answeredGone.set(keyOf(id), under.get(keyOf(id)) ?? []);
          }
          for (const id of answeredRefused(answer, batch)) {
            refused.set(keyOf(id), { id, under: under.get(keyOf(id)) ?? [] });
          }
          return answer;
        };
        // A record the org answers not in the bin though a read found it
        // there came back with a parent since, or is no longer there.
        const settled = await settleNotInBin(
          this.org,
          await undeleteRunDeletions({
            org: this.org,
            plan: [{ objectApiName, ids }],
            undelete: call,
            onRefused: (id, why) => tally.refusedWhole.add('undelete', objectApiName, id, why),
            ...(this.signal ? { signal: this.signal } : {}),
          }),
          [{ objectApiName, ids }],
          this.notes,
        );
        await this.notBroughtBack(journal, objectApiName, refused, settled.left);
        const outcome = await this.settleGone(
          objectApiName,
          settled,
          answeredGone,
          tally,
          remake,
          makesAgain,
        );
        for (const object of outcome.objects) tally.undelete(object);
        tally.leftBy('undelete', objectApiName, outcome.left);
        if (outcome.wrote) {
          tally.wrote = true;
          await journal.wrote(this.clock.aheadMs());
        }
        if (outcome.cancelled) tally.cancelled = true;
      }
    }
  }

  /**
   * Whether a record is one this pass can make again: of an object of the
   * checkpoint that holds no files, and held by its snapshot. Each object's
   * index is read once, as the pass first asks.
   */
  private makesAgain(): (objectApiName: string, id: string) => Promise<boolean> {
    const indexes = new Map<string, Promise<SnapshotIndex | undefined>>();
    const { checkpoint, folder } = this.request;
    return async (objectApiName, id) => {
      const object = checkpoint.objects.find((each) => each.objectApiName === objectApiName);
      if (!object || !recreatable(object)) return false;
      let index = indexes.get(objectApiName);
      if (!index) {
        // An index this machine cannot read makes nothing again: gone for good.
        index = SnapshotIndex.read(folder, checkpoint.snapshotId, objectApiName).catch(
          () => undefined,
        );
        indexes.set(objectApiName, index);
      }
      return (await index)?.has(id) === true;
    };
  }

  /**
   * Why records of `objects` the org answered are no longer in the recycle
   * bin are not made again in this rewind: what runs as they are made, which
   * its question did not ask about. Nothing when it did, or ran nothing, and
   * when no automation was read, which asks about nothing.
   */
  private remakeUnaskedWords(objects: readonly string[]): string | undefined {
    const asked = this.asked;
    if (!asked) return undefined;
    const names = [...new Set(objects)];
    const unasked = remakeUnasked(asked.automation, asked.steps, names, asked.accepted);
    if (unasked.fired.length === 0 && !unasked.blind) return undefined;
    return notAskedWords(this.request.orgName, names, unasked);
  }

  /**
   * Why a record of `objects[0]` the org answered is no longer in the recycle
   * bin is not made again, with what was to come back with it: the emails
   * what runs as each is made — and as an order or a contract made as a
   * draft is given its status back — sends, past what the org has left today
   * of a daily limit once what the rewind counted is sent. Nothing when they
   * fit, or could not be counted against a limit, as the rewind's own gate
   * judges them; what fits is counted, for the next one.
   *
   * Uncounted, the orders a rewind found gone as it brought them back were
   * made again, their flow emailing each, beyond the emails its gate had held
   * to what a Developer Edition had left of its fifteen.
   */
  private remakeEmailsWords(objects: readonly string[]): string | undefined {
    const counted = this.emailsCounted;
    const asked = this.asked;
    if (!counted || !asked) return undefined;
    const added = objects.flatMap((objectApiName): WrittenRecords[] => [
      { objectApiName, write: 'insert', records: 1 },
      ...(STATUS_LIFECYCLES[objectApiName] !== undefined
        ? [{ objectApiName, write: 'update' as const, records: 1 }]
        : []),
    ]);
    const before = checkpointEmails(counted.written, asked.automation, counted.limits);
    const after = checkpointEmails(
      [...counted.written, ...added],
      asked.automation,
      counted.limits,
    );
    const over = after.filter((check) => check.verdict === 'exceeds');
    if (over.length === 0) {
      counted.written.push(...added);
      return undefined;
    }
    const said = over.map((check) => {
      const more = check.emails - (before.find((b) => b.limit === check.limit)?.emails ?? 0);
      return (
        `${emailsOfLimit(more, check.limit)} more than the ` +
        `${emailsOfLimit(check.emails - more, check.limit)} it counted, past the ` +
        `${check.remaining ?? 0} of ${check.max ?? 0} ${this.request.orgName} has left today`
      );
    });
    return (
      'Kept as it is: Salesforce answered it is no longer in the recycle bin, and making it again ' +
      `sends ${said.join('; ')}. Rewind again: its preview counts it to make again, and its ` +
      'emails.'
    );
  }

  /**
   * `outcome` once what the org answered is no longer in the recycle bin is
   * settled — what the undelete left of `answered`, each with the records
   * named in the bin as coming back with it: what the checkpoint can make
   * again of them, and of what was to come back with them, goes to `remake`
   * when given, out of what the bring-back counts, its outcome now the
   * insert's; without it, they are left, in words that say what lifts it. A
   * record the checkpoint cannot make again is gone for good.
   *
   * Seen live: an account, a contact and a second account under the first
   * were deleted, then emptied from the bin. Read right after, all three and
   * the first account's two contacts were still in the bin, the undelete of
   * each answered "Entity is not in the recycle bin", and the rewind, asked
   * to make records again, named them refused and made nothing.
   *
   * Read object by object, a record of an object held through what it hangs
   * from is never made again, whether the org answered for it or for the
   * record it was to come back with: nothing proves the user sees what
   * others deleted of that object, and the record may be in the bin still,
   * out of sight. It is named out of reach.
   */
  private async settleGone(
    objectApiName: string,
    outcome: SyncUndeleteOutcome,
    answered: ReadonlyMap<string, readonly ChildRecord[]>,
    tally: PassTally,
    remake: IdSpoolWriter | undefined,
    makesAgain: (objectApiName: string, id: string) => Promise<boolean>,
  ): Promise<SyncUndeleteOutcome> {
    const gone = outcome.left.filter((id) => answered.has(keyOf(id)));
    if (gone.length === 0) return outcome;
    const moved = new Set<string>();
    let notRemade = 0;
    let outOfReach = 0;
    /** Why what making again would run unasked was left, the last said. */
    let notAsked: string | undefined;
    const outOfSight = (object: string): boolean => this.access.heldAs(object) === 'parent';
    // Kept by the checkpoint whatever becomes of them here: a later preview
    // takes them as stuck in the bin, and never counts them to bring back.
    await this.keepNotInBin(objectApiName, gone);
    for (const id of gone) {
      if (outOfSight(objectApiName)) {
        outOfReach++;
        tally.mark('outOfReach', objectApiName, id);
        for (const child of answered.get(keyOf(id)) ?? []) {
          tally.mark('outOfReach', child.objectApiName, child.id);
        }
        continue;
      }
      if (!(await makesAgain(objectApiName, id))) {
        tally.mark('lost', objectApiName, id);
        continue;
      }
      const along: ChildRecord[] = [];
      for (const child of answered.get(keyOf(id)) ?? []) {
        if (outOfSight(child.objectApiName)) {
          tally.mark('outOfReach', child.objectApiName, child.id);
        } else if (await makesAgain(child.objectApiName, child.id)) along.push(child);
      }
      // Made again only where what runs as it is made was asked about: what
      // its question never named stays, said, for a rewind after it to ask.
      const named = [objectApiName, ...along.map((child) => child.objectApiName)];
      const accepted = remake && this.accepted.remakes([id, ...along.map((child) => child.id)]);
      const unasked = accepted
        ? (this.remakeUnaskedWords(named) ?? this.remakeEmailsWords(named))
        : undefined;
      if (remake && accepted && unasked === undefined) {
        await remake.add(objectApiName, id);
        for (const child of along) await remake.add(child.objectApiName, child.id);
        moved.add(keyOf(id));
        continue;
      }
      if (unasked !== undefined) {
        notAsked = unasked;
        tally.notAsked.set(keyOf(id), unasked);
        for (const child of along) tally.notAsked.set(keyOf(child.id), unasked);
        continue;
      }
      notRemade++;
      tally.mark('notInBin', objectApiName, id);
      for (const child of along) tally.mark('notInBin', child.objectApiName, child.id);
    }
    const stays = gone.length - moved.size;
    return {
      ...outcome,
      objects: outcome.objects.map((object) => {
        if (object.objectApiName !== objectApiName) return object;
        const reasons =
          stays === 0
            ? neverBackSaidAs(object.reasons)
            : notRemade > 0
              ? neverBackSaidAs(object.reasons, notRemadeWordsOf)
              : notAsked !== undefined || outOfReach > 0
                ? neverBackSaidAs(object.reasons, () => notAsked ?? OUT_OF_REACH_WORDS)
                : object.reasons;
        return {
          ...object,
          planned: object.planned - moved.size,
          refused: Math.max(0, object.refused - moved.size),
          reasons,
        };
      }),
      left: outcome.left.filter((id) => !moved.has(keyOf(id))),
    };
  }

  /**
   * Name in the journal what the org refused to bring back of
   * `objectApiName`, once the undelete answered, and what was named to come
   * back with each — those of `refused` the read after it still found out of
   * the org (`left`): their undo leaves them in the bin. Unnamed, the undo of
   * a rewind that brought back one file of two, live, asked to send back two,
   * with the links and versions of both. Best effort, a failure said: the
   * undo then sets out to send them back too, and finds them gone.
   */
  private async notBroughtBack(
    journal: RewindJournal,
    objectApiName: string,
    refused: ReadonlyMap<string, { id: string; under: readonly ChildRecord[] }>,
    left: readonly string[],
  ): Promise<void> {
    if (refused.size === 0) return;
    const out = new Set(left.map(keyOf));
    const byObject = new Map<string, string[]>();
    const add = (object: string, id: string): void => {
      const ids = byObject.get(object) ?? [];
      ids.push(id);
      byObject.set(object, ids);
    };
    for (const [key, { id, under }] of refused) {
      if (!out.has(key)) continue;
      add(objectApiName, id);
      for (const child of under) add(child.objectApiName, child.id);
    }
    try {
      for (const [object, ids] of byObject) await journal.bringBackLeft(object, ids);
    } catch (err: unknown) {
      this.notes.push(
        `Which ${objectApiName} records ${this.request.orgName} refused to bring back could not ` +
          `be kept in the rewind’s journal (${extractErrorMessage(err)}): its undo may count them ` +
          'among what it sends back to the recycle bin.',
      );
    }
  }

  /**
   * Keep in the checkpoint's folder the records of `objectApiName` the org
   * answered are no longer in the recycle bin (`NotInBin`): best effort, a
   * failure said, which only has a later rewind send them once more.
   */
  private async keepNotInBin(objectApiName: string, ids: readonly string[]): Promise<void> {
    try {
      await NotInBin.add(this.request.folder, objectApiName, ids);
    } catch (err: unknown) {
      this.notes.push(
        `The ${objectApiName} records ${this.request.orgName} answered are no longer in the ` +
          `recycle bin could not be kept with the checkpoint (${extractErrorMessage(err)}): a ` +
          'later preview counts them to bring back again.',
      );
    }
  }

  /**
   * Name in the journal the records the recycle bin holds under `parents`,
   * through each of `cascades`, before they come back with them: the
   * children deleted with them, and those deleted on their own before them,
   * which the org may bring back too; and under those, through their own
   * object's cascades, their children, as deep as the bin holds them. The org
   * brings back with a record everything its delete took along: an account
   * comes back with its opportunity and the opportunity's lines, and an undo
   * that knew of the opportunity alone kept it for its lines, and the account
   * with it. Each is named beside the record of `parents` it hangs from, as
   * deep as it hangs: its undo sends it back to the bin with that record.
   * By parent, every record named under it (`byParent`), and of them, with
   * their objects, those but a person account's contact (`under`).
   *
   * A person account's own contact is not named: the org deletes it with its
   * account alone, never on its own, and an undo that sent it back to the bin
   * on its own was refused, and kept its account for it. It goes back to the
   * bin with its account, as the removal reads it.
   */
  private async nameChildren(
    journal: RewindJournal,
    reader: CompositeReader,
    cascades: readonly Cascade[],
    objectApiName: string,
    parents: readonly string[],
    asCarriers = false,
  ): Promise<{ byParent: Map<string, string[]>; under: Map<string, ChildRecord[]> }> {
    const byParent = new Map<string, string[]>();
    const under = new Map<string, ChildRecord[]>();
    const seen = new Set(parents.map(keyOf));
    /** Per record named, the record of `parents` it hangs from. */
    const rootOf = new Map(parents.map((id) => [keyOf(id), keyOf(id)]));
    const found = new Map<string, string[]>();
    /**
     * Per object found, beside each of its records, the record of `parents`
     * it hangs from — of a carrier's, the record it hangs from itself.
     */
    const roots = new Map<string, string[]>();
    let level: Array<{ objectApiName: string; cascades: readonly Cascade[]; ids: string[] }> = [
      { objectApiName, cascades, ids: [...parents] },
    ];
    while (level.length > 0) {
      /** The records found at this level, per object: the parents of the next. */
      const next = new Map<string, string[]>();
      for (const { objectApiName: parentObject, cascades: listed, ids } of level) {
        for (const list of idLists(ids, RECORDS_PER_CALL)) {
          const relations = listed.filter(({ child }) => !this.noBin.has(child));
          if (relations.length === 0) break;
          const reads = relations.map(({ child, field, persons }) => ({
            objectApiName: child,
            soql:
              `SELECT Id, ${assertSoqlIdentifier(field)}${persons ? `, ${PERSON_ACCOUNT_FLAG}` : ''}` +
              `${filtersBinAfter(child) ? ', IsDeleted' : ''} ` +
              `FROM ${assertSoqlIdentifier(child)} WHERE ${field} IN (${list})` +
              `${filtersBinAfter(child) ? '' : ' AND IsDeleted = true'}`,
            scanAll: true,
          }));
          const outcomes = await readStreams(reader, reads, (index, rows) => {
            const { child, field, persons } = relations[index];
            for (const row of rows) {
              const parent = row[field];
              if (typeof row.Id !== 'string' || typeof parent !== 'string') continue;
              if (filtersBinAfter(child) && row.IsDeleted !== true) continue;
              const key = keyOf(row.Id);
              const root = rootOf.get(keyOf(parent));
              if (root === undefined || seen.has(key)) continue;
              seen.add(key);
              rootOf.set(key, root);
              byParent.set(root, [...(byParent.get(root) ?? []), row.Id]);
              if (persons && row[PERSON_ACCOUNT_FLAG] === true) continue;
              under.set(root, [...(under.get(root) ?? []), { objectApiName: child, id: row.Id }]);
              found.set(child, [...(found.get(child) ?? []), row.Id]);
              roots.set(child, [...(roots.get(child) ?? []), asCarriers ? keyOf(parent) : root]);
              next.set(child, [...(next.get(child) ?? []), row.Id]);
            }
          });
          outcomes.forEach((outcome, index) => {
            if (outcome.read) return;
            // An object that keeps no IsDeleted has no recycle bin — a case's
            // team members, a case team template's members: deleted for good
            // with their parent, nothing of it waits in the bin to come back.
            // The org's answer says so, once: it is not read again, and no
            // warning is given (a live rewind gave one under every record).
            if (NO_RECYCLE_BIN.test(outcome.reason)) {
              this.noBin.add(relations[index].child);
              return;
            }
            this.notes.push(
              `The ${relations[index].child} records that come back with ${parentObject} could ` +
                `not be read (${outcome.reason}): Undo may not send those ${objectApiName} ` +
                'records back to the recycle bin.',
            );
          });
        }
      }
      level = [];
      for (const [child, ids] of next) {
        level.push({ objectApiName: child, cascades: await this.cascadesUnder(child), ids });
      }
    }
    for (const [child, ids] of found) {
      await journal.withParent(child, ids, roots.get(child), { carriers: asCarriers });
    }
    if (asCarriers) for (const ids of byParent.values()) for (const id of ids) this.carried.add(id);
    return { byParent, under };
  }

  /**
   * The cascades of an object whose records came back with a parent, read
   * once: none, said, when the org gives no describe of it.
   */
  private cascadesUnder(objectApiName: string): Promise<Cascade[]> {
    let cascades = this.cascadesOfObject.get(objectApiName);
    if (!cascades) {
      cascades = this.cascadesOf(objectApiName).catch((err: unknown) => {
        this.notes.push(
          `The records that come back with ${objectApiName} records could not be told ` +
            `(${extractErrorMessage(err)}): Undo may not send them back to the recycle bin.`,
        );
        return [];
      });
      this.cascadesOfObject.set(objectApiName, cascades);
    }
    return cascades;
  }

  /**
   * Give `spool`'s records their checkpoint values back, a chunk of 2,000 a
   * call. Before the deletions, a record given back after them too is given
   * back in a call of its own whose count is not the result's: its give-back
   * after the deletions settles it. After them, a refusal says what the
   * record waited for.
   */
  private async giveBack(
    journal: RewindJournal,
    plan: RewindPlan,
    spool: IdSpool,
    phase: 'before' | 'after',
    allowOf: (objectApiName: string) => string[],
    afterKeys: RecordKeySet,
    tally: PassTally,
    stamp: (stamps: Readonly<Record<string, string>>) => void,
  ): Promise<void> {
    const { checkpoint, folder } = this.request;
    for (const { objectApiName, count } of spool.objects) {
      if (tally.cancelled || this.stopped()) {
        tally.restore({ ...emptyRestore(objectApiName), planned: count, notReached: count });
        tally.cancelled = true;
        continue;
      }
      const fields = allowOf(objectApiName);
      const index = await SnapshotIndex.read(folder, checkpoint.snapshotId, objectApiName);
      const held = plan.giveBack.heldBy.find((entry) => entry.objectApiName === objectApiName);
      const status = fields.find((field) => field.toLowerCase() === 'status');
      const own = rewindWriters(checkpoint.takenBy, this.userId);
      for await (const page of spool.pages(objectApiName, SNAPSHOT_CHUNK_IDS)) {
        // Made again by this pass, the bin no longer giving it back: the
        // record that stands for it holds the checkpoint's values already.
        const ids = page.filter((id) => !index.retired(id));
        if (ids.length === 0) continue;
        if (tally.cancelled || this.stopped()) {
          tally.restore({
            ...emptyRestore(objectApiName),
            planned: ids.length,
            notReached: ids.length,
          });
          tally.cancelled = true;
          continue;
        }
        const call = async (
          chunk: readonly string[],
          written: readonly string[],
          rows?: (row: OrgRow) => boolean,
          told: Pick<SyncRestoreInput, 'counted' | 'onRefused'> = {},
        ): Promise<SyncRestoreOutcome> => {
          const outcome = await restoreOverwrites({
            org: readingByStamp(this.org, checkpoint.objects),
            plan: [{ objectApiName, backup: checkpoint.snapshotId, ids: [...chunk] }],
            backups: writtenBack(index.chunk(chunk), objectApiName, written, rows, this.leftFields),
            fields: { [objectApiName]: [...written] },
            changedAfter: plan.restore.changedAfter,
            ownWriters: own,
            readAgainBut: own,
            ...givingBackAmong(this.others, plan.dir),
            includeChanged: false,
            stamps: { ...plan.restore.stamps, ...this.stamps },
            keep: journal.keep,
            stampsFor: () => true,
            ...told,
            ...(this.signal ? { signal: this.signal } : {}),
          });
          stamp(outcome.stamps);
          this.underWrites.gaveBack(objectApiName, outcome);
          if (outcome.wrote) {
            tally.wrote = true;
            await journal.wrote(this.clock.aheadMs());
          }
          if (outcome.cancelled) tally.cancelled = true;
          return outcome;
        };
        // An order activated since, Draft at the checkpoint: its status
        // first, alone, its other fields locked until it is back in Draft.
        if (objectApiName === 'Order' && status !== undefined) {
          await call(ids, [status], (row) => row[status] === 'Draft');
          if (tally.cancelled) continue;
        }
        const twice = phase === 'before' ? ids.filter((id) => afterKeys.has(id)) : [];
        if (twice.length > 0) {
          await call(twice, fields);
          if (tally.cancelled) continue;
        }
        const once = twice.length > 0 ? ids.filter((id) => !afterKeys.has(id)) : ids;
        if (once.length === 0) continue;
        // What the pass brought back, given its checkpoint values, or gone —
        // the org refused it —, is part of bringing it back: counted apart
        // from what was changed since, as the preview counts what it gives
        // back.
        const cameBack: Record<'restored' | 'alreadyGone', string[]> = {
          restored: [],
          alreadyGone: [],
        };
        const outcome = await call(once, fields, undefined, {
          counted: (id, as) => void (this.comesBack.has(id) && cameBack[as].push(id)),
          onRefused: (id, why) => tally.refusedWhole.add('restore', objectApiName, id, why),
        });
        for (const object of outcome.objects) tally.restore(object, cameBack);
        tally.leftBy('restore', objectApiName, outcome.left);
        // Given back but for a value the org refused: named in its words.
        tally.leftBy('restore', objectApiName, outcome.without?.keys() ?? []);
        tally.refusedValues.add(objectApiName, outcome.without);
        const result = outcome.objects[0];
        if (
          phase === 'after' &&
          held &&
          result &&
          result.refused + (result.restoredWithout ?? 0) > 0
        ) {
          const waited = tally.heldInPlace.get(objectApiName) ?? {
            reason: heldInPlaceReason(objectApiName, held.by),
            ids: new RecordKeySet(),
          };
          for (const id of outcome.left) waited.ids.add(id);
          for (const id of outcome.without?.keys() ?? []) waited.ids.add(id);
          tally.heldInPlace.set(objectApiName, waited);
        }
      }
    }
  }

  // ─── The verify ───

  /**
   * What still differs once the org was read again, per object and reason,
   * each record named once: see the module's comment.
   */
  private async residualOf(
    verify: DiffRead,
    fresh: DiffRead,
    made: readonly PlanMade[],
    /** What its passes did, the last first. */
    tallies: readonly PassTally[],
  ): Promise<RewindResidual[]> {
    const groups = new Map<string, RewindResidual>();
    const add = (
      objectApiName: string,
      reason: RewindResidualReason,
      id: string,
      extra: { by?: string; message?: string } = {},
    ): void => {
      const at = `${objectApiName}\u0000${reason}\u0000${extra.by ?? ''}\u0000${extra.message ?? ''}`;
      let group = groups.get(at);
      if (!group) {
        group = {
          objectApiName,
          reason,
          ...(extra.by !== undefined ? { by: extra.by } : {}),
          count: 0,
          ids: [],
          ...(extra.message !== undefined ? { message: extra.message } : {}),
        };
        groups.set(at, group);
      }
      group.count++;
      if (group.ids.length < REWIND_RESIDUAL_IDS) group.ids.push(id);
    };
    const last = made[made.length - 1];
    const objects = [...this.request.checkpoint.objects].sort((a, b) => a.readOrder - b.readOrder);
    const throughCarriers = await this.throughCarriers(verify.dir);
    for (const object of objects) {
      const name = object.objectApiName;
      // Of a rewind limited to some objects, the others are counted apart (`scopeOf`).
      if (this.picked !== undefined && !this.picked.has(name)) continue;
      const found: Array<{ cls: RewindClass; id: string }> = [];
      for (const cls of STILL_DIFFERING) {
        for await (const row of rowsOf(classFileOf(verify.dir, name, cls))) {
          if (typeof row.Id !== 'string') continue;
          // In the bin with a carrier, as before the rewind: nothing of the
          // checkpoint differs in it, whatever went with that carrier.
          if (cls === 'comesBackWithParent' && throughCarriers.has(row.Id)) continue;
          found.push({ cls, id: row.Id });
        }
      }
      if (found.length === 0) continue;
      const rows = await this.whoChanged(verify.dir, name, found);
      // As the rewind first read the org, before it wrote anything.
      const firstRead =
        verify.dir === fresh.dir ? rows : await this.whoChanged(fresh.dir, name, found);
      const kept = this.keptOf(last, name);
      // Gone for good when the rewind began: the preview it acted on named it
      // among what can't be taken back, and nothing the rewind sends reaches
      // it, so it is not counted among what still differs — every rewind of
      // the checkpoint would otherwise end partial on it. Gone for good still,
      // whatever the verify reads: a record the bin keeps for good under a
      // parent the rewind brought back reads as one to bring back once that
      // parent is live, which no read tells. One found gone for good only as
      // the rewind ran — the org answered it is no longer in the recycle bin,
      // which no read had told — is named.
      const goneBefore = new RecordKeySet();
      for await (const row of rowsOf(classFileOf(fresh.dir, name, 'goneForGood'))) {
        if (typeof row.Id === 'string') goneBefore.add(row.Id);
      }
      for (const { cls, id } of found) {
        if (goneBefore.has(id)) continue;
        if (cls === 'goneForGood') {
          add(name, 'goneForGood', id);
          continue;
        }
        const keptWords = LEFT_AS_IT_IS[cls];
        if (keptWords !== undefined) {
          add(name, 'kept', id, { message: keptWords });
          continue;
        }
        const row = rows.get(keyOf(id));
        const { whose, by } = whoseChange(id, row, firstRead.get(keyOf(id)), {
          before: this.before,
          early: this.early,
          mine: this.isOwn(id, row),
          owners: this.owners,
        });
        if (whose === 'another') {
          add(name, 'changedDuringRewind', id, by ? { by } : {});
          continue;
        }
        const own = whose === 'rewind';
        // Left, in whole or in part, for what an object not picked holds:
        // named with the object to add, in the words of the plan that left it.
        const limited = made
          .map(({ plan }) => plan.limited?.why.get(keyOf(id)))
          .find((words) => words !== undefined);
        if (limited !== undefined) {
          add(name, 'kept', id, { message: limited });
          continue;
        }
        // Dated by the rewind's own write, a record the org refused a value of
        // read as one its automation had set again, and one it refused to
        // delete too, whose children went on their own; one the last pass
        // made again, by its new Id, is in no plan.
        const valueRefused =
          BRICK_OF[cls] === 'removal'
            ? tallies.some((tally) => tally.refusedWhole.wordsOf('removal', name, id) !== undefined)
            : BRICK_OF[cls] === 'restore' && tallies[0]?.left.restore.get(name)?.has(id) === true;
        const acted = made.some(({ acted: actedOn }) => actedOn.get(name)?.has(id) === true);
        if (!acted && !valueRefused) {
          const byItsOwn = own && this.early?.mayHold(name, id) !== true;
          add(name, byItsOwn ? 'automation' : 'changedSincePreview', id);
          continue;
        }
        const keptFor = last.stays?.has(id) === true ? undefined : kept(id, cls);
        if (keptFor !== undefined) {
          add(name, 'kept', id, { message: keptFor });
          continue;
        }
        // Brought back with a carrier, its give-back refused: it went back to
        // the bin with that carrier, dated by the rewind's delete, and is
        // named in the words the org refused its values in.
        if (
          cls === 'withParent' &&
          tallies.some((tally) => tally.left.restore.get(name)?.has(id) === true)
        ) {
          add(name, 'refused', id, { message: this.refusalOf(tallies, 'restore', name, id) });
          continue;
        }
        if (own && !valueRefused) {
          add(name, ...signedByIt(this.others?.read, name, id));
          continue;
        }
        // The org answered it is no longer in the recycle bin: gone for good
        // when the checkpoint cannot make it again, left as it is when making
        // it again was not accepted. Read again once the org answered, it is
        // one to make again: the checkpoint keeps that answer (`NotInBin`).
        if (BRICK_OF[cls] === 'undelete' || cls === 'toRecreate') {
          if (tallies.some((tally) => tally.outOfReach.get(name)?.has(id) === true)) {
            add(name, 'kept', id, { message: OUT_OF_REACH_WORDS });
            continue;
          }
          if (tallies.some((tally) => tally.lost.get(name)?.has(id) === true)) {
            add(name, 'goneForGood', id);
            continue;
          }
          const notAsked = tallies
            .map((tally) => tally.notAsked.get(keyOf(id)))
            .find((words) => words !== undefined);
          if (notAsked !== undefined) {
            add(name, 'kept', id, { message: notAsked });
            continue;
          }
          if (tallies.some((tally) => tally.notInBin.get(name)?.has(id) === true)) {
            add(name, 'notInBin', id);
            continue;
          }
        }
        // One to bring back made again instead is said in the insert's words.
        const brick =
          BRICK_OF[cls] === 'undelete' &&
          tallies.some((tally) => tally.left.recreate.get(name)?.has(id) === true)
            ? 'recreate'
            : BRICK_OF[cls];
        const keptUnder =
          brick === 'removal' ? this.keptForDependents(tallies, name, id) : undefined;
        if (keptUnder !== undefined) {
          add(name, 'kept', id, { message: keptForWords(keptUnder) });
          continue;
        }
        add(name, 'refused', id, {
          message: brick ? this.refusalOf(tallies, brick, name, id) : STILL_DIFFERS,
        });
      }
    }
    await this.linksStillDiffering(verify.dir, made, tallies, add);
    const { userNames } = fresh.diff;
    return withUserNames(this.org, [...groups.values()], userNames, verify.diff.userNames);
  }

  /**
   * The links between files and records the verify still finds otherwise
   * than the checkpoint holds them, each named once, by the Id the verify
   * names it by: kept, when Salesforce refuses whatever is sent — a link to
   * a user, the sharing type of a link to an account —; refused, in the
   * org's words, when a pass wrote it and the org refused; changed since
   * the preview, when no pass set out to write it.
   */
  private async linksStillDiffering(
    dir: string,
    made: readonly PlanMade[],
    tallies: readonly PassTally[],
    add: (
      objectApiName: string,
      reason: RewindResidualReason,
      id: string,
      extra?: { message?: string },
    ) => void,
  ): Promise<void> {
    if (this.request.checkpoint.files === undefined) return;
    // A rewind that leaves the files out counts their links apart (`scopeOf`).
    if (this.picked !== undefined && !this.picked.has(FILE_OBJECT)) return;
    const pairOf = (link: Pick<FileLinkLine, 'ContentDocumentId' | 'LinkedEntityId'>): string =>
      `${keyOf(link.ContentDocumentId)}:${keyOf(link.LinkedEntityId)}`;
    const acted = new Set<string>();
    for (const { plan } of made) {
      for (const { file } of [plan.links.unlink, plan.links.relink, plan.links.share]) {
        for await (const row of rowsOf(file)) {
          const link = fileLinkLineSchema.safeParse(row);
          if (link.success) acted.add(pairOf(link.data));
        }
      }
    }
    const refusals = new Map<string, string>();
    for (const tally of [...tallies].reverse()) {
      for (const part of ['unlink', 'relink', 'share'] as const) {
        for (const { id, reason } of tally.links[part].left) refusals.set(keyOf(id), reason);
      }
    }
    for (const cls of ['linkAdded', 'linkRemoved', 'linkChanged'] as const) {
      for await (const row of rowsOf(fileLinkClassFileOf(dir, cls))) {
        const parsed = fileLinkLineSchema.safeParse(row);
        if (!parsed.success) continue;
        const link = parsed.data;
        const changed =
          cls === 'linkChanged' ? fileLinkChangedLineSchema.safeParse(row) : undefined;
        const typeOnly =
          changed?.success === true &&
          changed.data.now.Visibility === link.Visibility &&
          changed.data.now.ShareType !== link.ShareType &&
          link.LinkedEntityId.startsWith(ACCOUNT_PREFIX);
        if (typeOnly) {
          add(FILE_LINK_OBJECT, 'kept', link.Id, { message: SHARE_TYPE_WORDS });
          continue;
        }
        if (cls === 'linkAdded' && link.LinkedEntityId.startsWith(USER_PREFIX)) {
          add(FILE_LINK_OBJECT, 'kept', link.Id, { message: USER_LINK_WORDS });
          continue;
        }
        if (!acted.has(pairOf(link))) {
          add(FILE_LINK_OBJECT, 'changedSincePreview', link.Id);
          continue;
        }
        add(FILE_LINK_OBJECT, 'refused', link.Id, {
          message: refusals.get(keyOf(link.Id)) ?? STILL_DIFFERS,
        });
      }
    }
  }

  /**
   * The carriers a read in `dir` found, and what it found coming back with a
   * parent through them only, as far down as that goes, by key: records the
   * checkpoint does not hold, in the recycle bin as they were before the
   * rewind. A carrier found again by the verify carries what of the checkpoint
   * the org refused to give back, which is named on its own.
   */
  private async throughCarriers(dir: string): Promise<RecordKeySet> {
    const through = new RecordKeySet();
    const objects = this.request.checkpoint.objects;
    for (const { objectApiName } of objects) {
      for await (const row of rowsOf(classFileOf(dir, objectApiName, 'carrier'))) {
        if (typeof row.Id === 'string') through.add(row.Id);
      }
    }
    for (let grew = through.size > 0; grew;) {
      grew = false;
      for (const object of objects) {
        const coming = new RecordKeySet();
        for await (const row of rowsOf(
          classFileOf(dir, object.objectApiName, 'comesBackWithParent'),
        )) {
          if (typeof row.Id === 'string') coming.add(row.Id);
        }
        if (coming.size === 0) continue;
        for await (const row of rowsOf(deletedSpoolOf(dir, object.objectApiName))) {
          if (typeof row.Id !== 'string' || !coming.has(row.Id) || through.has(row.Id)) continue;
          if (object.cascadeParents.some((field) => through.has(row[field]))) {
            through.add(row.Id);
            grew = true;
          }
        }
      }
    }
    return through;
  }

  /** Who last changed the records `found` names, and when, as the verify read them. */
  private async whoChanged(
    dir: string,
    objectApiName: string,
    found: ReadonlyArray<{ id: string }>,
  ): Promise<Map<string, { by?: string; at?: string }>> {
    const wanted = new Set(found.map(({ id }) => keyOf(id)));
    const rows = new Map<string, { by?: string; at?: string }>();
    for (const file of [liveSpoolOf(dir, objectApiName), deletedSpoolOf(dir, objectApiName)]) {
      for await (const row of rowsOf(file)) {
        if (typeof row.Id !== 'string' || !wanted.has(keyOf(row.Id))) continue;
        rows.set(keyOf(row.Id), {
          ...(typeof row.LastModifiedById === 'string' ? { by: row.LastModifiedById } : {}),
          ...(typeof row.LastModifiedDate === 'string' ? { at: row.LastModifiedDate } : {}),
        });
      }
    }
    return rows;
  }

  /**
   * Of a rewind limited to some objects, the objects not picked its first
   * pass deletes records of, as an estimate prices them: what it sends on its
   * own and what goes with a record it deletes, created since; what comes
   * back with a parent, deleted again by the second pass.
   */
  private unpickedWrites(diff: RewindDiff, plan: RewindPlan): RewindDiff['objects'] {
    const read = new Map(diff.objects.map((object) => [object.objectApiName, object]));
    return plan.objects.flatMap((counts) => {
      const object = read.get(counts.objectApiName);
      if (object === undefined || this.picked?.has(counts.objectApiName) !== false) return [];
      const deleting = counts.deleted + counts.withParentDeleted + counts.nextPassDeleted;
      if (deleting === 0) return [];
      return [
        {
          ...object,
          toDelete: {
            createdSince: counts.deleted + counts.withParentDeleted,
            broughtBackSince: 0,
            comesBackWithParent: counts.nextPassDeleted,
          },
          toGiveBack: { records: 0, fields: 0, clearedLookups: 0 },
          toBringBack: { inBin: 0, withParent: 0, deletedWhileTaken: 0 },
          toRecreate: 0,
          cannotUndo: [],
          touched: 0,
          unexplained: 0,
        },
      ];
    });
  }

  /** Whether the record's last change after Tr is the rewind's own: by its users, or no later than a date it left. */
  private isOwn(id: string, row: { by?: string; at?: string } | undefined): boolean {
    if (row?.by !== undefined && this.owners.has(keyOf(row.by))) return true;
    return dateMs(row?.at) <= (this.stampOf.get(keyOf(id)) ?? Number.NaN);
  }

  /** Keep what the rewind left as the checkpoint holds it: a removal of the run that made it takes it as the run's. */
  private async keepGivenBack(rewindId: string, last: DiffRead, begun: number): Promise<void> {
    const { folder, checkpoint } = this.request;
    const first = new Date(begun - ORG_DATE_GRAIN_MS).toISOString();
    const own = { first, last: last.diff.readAt, userId: this.userId };
    try {
      await keepGivenBack({
        folder,
        checkpoint,
        rewindId,
        readDir: last.dir,
        // Stamped by it, a part stopped before this one included, or written by its user since.
        isOwn: (id, { by, at }) =>
          this.isOwn(id, { at }) || (dateMs(at) > this.before && this.isOwn(id, { by, at })),
        spans: this.userId === '' ? this.spans : [...this.spans, own],
      });
    } catch (err: unknown) {
      this.notes.push(
        `What the rewind gave back could not be listed (${extractErrorMessage(err)}): a removal ` +
          'of the run that made those records reads them as changed since, and keeps them.',
      );
    }
  }

  /** Dates the rewind's writes left on records: its own doing, whoever the org names. */
  private addStamps(stamps: Readonly<Record<string, string>>): void {
    for (const [id, at] of Object.entries(stamps)) {
      this.stamps[id] = at;
      const ms = dateMs(at);
      const key = keyOf(id);
      if (Number.isFinite(ms) && !((this.stampOf.get(key) ?? Number.NEGATIVE_INFINITY) > ms)) {
        this.stampOf.set(key, ms);
      }
    }
  }

  /**
   * Why the last plan kept a record of `objectApiName` it would otherwise act
   * on, in the rewind's words: by the ids it names, or, for a record to delete
   * it did not hand the removal, by the reason it kept that object's records
   * for. Undefined for a record it did not keep, and for one it names left
   * for a reason of no such words — changed while the rewind ran —: said in
   * the words of the others, a relation changed as the rewind read the org
   * was said kept with its contact, live.
   */
  private keptOf(
    made: PlanMade,
    objectApiName: string,
  ): (id: string, cls: RewindClass) => string | undefined {
    const ofObject = made.plan.left.filter((entry) => entry.objectApiName === objectApiName);
    const entries = ofObject.filter((entry) => KEPT_WORDS[entry.reason] !== undefined);
    return (id, cls) => {
      if (entries.length === 0) return undefined;
      const named = ofObject.find((entry) => entry.ids.some((held) => keyOf(held) === keyOf(id)));
      if (named) return KEPT_WORDS[named.reason];
      if (BRICK_OF[cls] === 'removal' && !made.plan.deletes.has(keyOf(id)))
        return KEPT_WORDS[entries[0].reason];
      return undefined;
    };
  }

  /**
   * What the removal of its object ended in, of the last pass to leave a
   * record it set out to delete, when records that stay — they existed at the
   * checkpoint, were made while it was taken, or were changed since the rewind
   * began — had it keep some of the object, and the org did not refuse this
   * one: the rewind's own choice, never the org's refusal. Undefined for any
   * other record.
   */
  private keptForDependents(
    tallies: readonly PassTally[],
    objectApiName: string,
    id: string,
  ): ForgeUndoObjectResult | undefined {
    for (const tally of tallies) {
      if (tally.left.removal.get(objectApiName)?.has(id) !== true) continue;
      if (tally.refusedWhole.wordsOf('removal', objectApiName, id) !== undefined) return undefined;
      const result = tally.deleted.get(objectApiName);
      return result && result.keptDependents > 0 && result.heldBy.length > 0 ? result : undefined;
    }
    return undefined;
  }

  /** The words a brick refused a record in, from the last pass that left it; generic when none says. */
  private refusalOf(
    tallies: readonly PassTally[],
    brick: Brick,
    objectApiName: string,
    id: string,
  ): string {
    // A record that waited for the deletes in any pass says so, whichever
    // pass refused it last.
    const waited =
      brick === 'restore'
        ? tallies
            .map((tally) => tally.heldInPlace.get(objectApiName))
            .find((held) => held?.ids.has(id) === true)?.reason
        : undefined;
    for (const tally of tallies) {
      if (tally.left[brick].get(objectApiName)?.has(id) !== true) continue;
      const { restored: restore, undeleted: undelete, recreated: recreate, deleted } = tally;
      const said = { restore, undelete, recreate, removal: deleted }[brick].get(objectApiName);
      const others = (said?.reasons ?? []).filter((reason) => reason !== waited);
      const values = brick === 'restore' ? tally.refusedValues : undefined;
      const words =
        values?.wordsOf(objectApiName, id) ??
        tally.refusedWhole.wordsOf(brick, objectApiName, id) ??
        leadingReason(values?.ofWholeRecords(objectApiName, others) ?? others);
      if (words === undefined) continue;
      return waited ? `${words} — ${waited}` : words;
    }
    return waited ?? STILL_DIFFERS;
  }
}

/**
 * A reader of a chunk of the snapshot, each row as a rewind writes it back:
 * its id and the fields of `fields` it holds, less what its kind of account
 * cannot hold — a person account's name, which the org computes, would be
 * sent, refused, and sent again without — and only the rows `rows` keeps.
 */
function writtenBack(
  reader: BackupReader,
  objectApiName: string,
  fields: readonly string[],
  rows?: (row: OrgRow) => boolean,
  left?: ReadonlyMap<string, ReadonlySet<string>>,
): BackupReader {
  return {
    batches: async (operationId, object, size) => {
      const batches = await reader.batches(operationId, object, size);
      if (!batches) return null;
      return {
        async *[Symbol.asyncIterator]() {
          for await (const batch of batches) {
            const written = batch
              .filter((row) => rows?.(row) ?? true)
              .map((row) =>
                withoutLeft(
                  rowToWriteBack(objectApiName, row, fields),
                  typeof row.Id === 'string' ? left?.get(keyOf(row.Id)) : undefined,
                ),
              );
            if (written.length > 0) yield written;
          }
        },
      };
    },
  };
}

/**
 * `row` without the fields `left` names, in lower case: a record's lookups a
 * rewind of some objects leaves, as they name a record it leaves deleted.
 */
function withoutLeft<T extends Record<string, unknown>>(
  row: T,
  left: ReadonlySet<string> | undefined,
): T {
  if (left === undefined) return row;
  for (const field of Object.keys(row)) {
    if (field !== 'Id' && left.has(field.toLowerCase())) delete row[field];
  }
  return row;
}
