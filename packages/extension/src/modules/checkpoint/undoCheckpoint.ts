/**
 * The undo of a rewind, as the panel and the command line ask for one: the
 * guards and gates a rewind passes before it writes, then the undo itself
 * (`undoRewind`), and the checkpoint told it was undone.
 *
 * `undoRewind` takes the rewind back from its journal and nothing else: it
 * neither guards the org nor takes its lock. Here, nothing is read before the
 * guard has said the org is no production org, is the checkpoint's own and
 * lets its user see and put back every record; and nothing is written before
 * the org's lock is held, for the undo's whole length, no SandForge run of
 * this machine writes to the org, what the undo's writes fire was accepted,
 * the day's requests are enough, the emails its writes make the org send
 * fit what it has left of each daily limit (`rewindEmails.ts`) — and, where
 * the org delivers the emails of what still runs or would not say whether it
 * does, were accepted (`EMAILS_DELIVERED`), the lease of a mute read back
 * before the first write leaving none running unaccepted —, and the files
 * the rewind deleted, which the undo brings back, fit the file storage the
 * org has left: a file in the recycle bin takes none, and its undelete
 * counts it again (P-A8, `FILE_STORAGE`). Nor does it bring back, unless
 * accepted, what a DataOps masking or erasure of the org since the rewind
 * took away (`undoPredates.ts`, `REWIND_PREDATES_ERASURE`). Each refusal
 * names why, and writes nothing. A masking given back since, that held as the
 * rewind ran, counts again from its first write (`markUndoBegun`); one the
 * rewind itself brought back counts no more once the undo took back all of it,
 * read again (`markUndoEnded`).
 *
 * What the undo writes is what the rewind's journal says it did, read before
 * the gates: what it deleted comes back from the recycle bin, what it wrote
 * over gets its values back, what it brought back goes back to the bin, and
 * so does what it made again, which the result names apart; a link between a
 * file and a record the rewind removed is inserted again, one it inserted
 * removed, and the sharing it gave back given back. Those objects'
 * automation is read as a rewind reads it, undeletes included, the links'
 * among them.
 *
 * A user without View All Data and Modify All Data is read object by object
 * again (`rewindAccess.ts`). Such a user undoes only a rewind made as
 * themselves: what another user's rewind deleted is that user's deletion in
 * the recycle bin, which Salesforce restores to a user with Modify All Data
 * alone (P-B3). And only when they still hold whole every object the undo
 * takes back: an undo is not begun to be left part way for an object it may
 * not read. Either refusal writes nothing, and the undo stays offered.
 *
 * Once through, a record it gave back that differs again from its values
 * from before the rewind is named by who last changed it: the user it writes
 * as and the org's Automated Process are its own — automation that set the
 * field again on save —, anyone else changed it during the undo, which makes
 * it unstable. An undo that went through marks the checkpoint's last rewind
 * undone (`lastRewind.undoneAt`): the list no longer offers it. What someone
 * changed since the rewind is theirs to keep, and leaves nothing to undo. One
 * stopped part way, that took nothing back, or that the org refused part of
 * leaves the mark off, and is offered again: the next undo takes up what this
 * one left, once the rule that refused it is lifted.
 */

import {
  blindedBy,
  firedOnRemovalStepsOf,
  type CheckpointRefusal,
  type CheckpointRefusalCode,
  type ForgeRemovalSteps,
  type ForgeTargetAutomation,
  type MutedAutomation,
  type OrgCheckpoint,
  type OrgTypeAndEdition,
  type RewindResidual,
  type RewindResult,
  type RewindStatus,
} from '@sandforge/shared';
import { isMuteRefusedError, mutePartOf } from '../forge/AutomationMuteLease.js';
import { deliverabilityPartOf, type DeliverabilityGate } from '../forge/ForgeRunGate.js';
import { readEmailDeliverability } from '../forge/targetDeliverability.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { limitSplitting, splitAllowanceOf } from '../../core/common/governorLimit.js';
import { setBackToDraftOf, type RunRemovalOptions } from '../forge/ForgeRunRemoval.js';
import type { UndeleteCall } from '../sync/SyncRunUndelete.js';
import { guardCheckpoint, type CheckpointGuardConnection } from './checkpointGuard.js';
import { OrgReadStopped, compositeReader } from './compositeQueries.js';
import { markUndoBegun, markUndoEnded, type ChangedSince } from './dataChangeMarks.js';
import type { CheckpointFolder, OrgCheckpointStore, OrgLockHolder } from './OrgCheckpointStore.js';
import { actAccessOf, type ActAccess } from './rewindAccess.js';
import { firedCount } from './rewindBounds.js';
import {
  actDeliverability,
  afterLeaseEmailsRefusal,
  checkpointEmails,
  checkpointEmailsUncounted,
  emailsRefusal,
  emailsUncountedWords,
  writtenByUndo,
} from './rewindEmails.js';
import { FILE_LINK_OBJECT, FILE_OBJECT, holdsCustomSettings } from './checkpointScope.js';
import { budgetRefusal, fileStorageRefusal, readBudget, undoEstimate } from './rewindEstimate.js';
import {
  readRewindJournal,
  rewoundObjects,
  undoPlansOf,
  type SpooledUndoPlans,
} from './rewindJournal.js';
import { noteRewindUndone } from './rewindLedger.js';
import { counted } from './rewindCalls.js';
import {
  automationUnread,
  heldWhile,
  muteOfSteps,
  type MuteOfWrites,
  type RewindOrg,
} from './rewindOrg.js';
import { idLists, RECORDS_PER_CALL } from '../dataops/RecordRemoval.js';
import { withUserNames } from './residualNames.js';
import { changesInComposites } from './rewindOthers.js';
import { rewindWriters } from './rewindPlan.js';
import { runsUnderway } from './runsUnderway.js';
import { writesNoted } from '../sync/sessionCallsOut.js';
import type { SinceAccepted } from './sinceAccepted.js';
import {
  changedAfterList,
  changedSinceRewind,
  objectsGivenBack,
  undoPredatesRefusal,
} from './undoPredates.js';
import { deeperInBin, sinceWithDeeper } from './undoDeeper.js';
import { heldResidual } from './undoHeld.js';
import { undoRewind, type UndoResidual, type UndoRewindOutcome } from './undoRewind.js';
import { callsLeft, madeUnnamed, readsOfCallsLeft, rewindUnderway } from './undoUnderway.js';

/** How far an undo is. */
export interface UndoProgress {
  percentage: number;
  step: string;
}

/** What an undo works with. */
export interface UndoCheckpointDeps {
  /** The org, as a rewind reads and writes it. */
  org: RewindOrg;
  /** Takes records out of the recycle bin by their ids (`conn.soap.undelete`). */
  undelete: UndeleteCall;
  /** Told, before the first undelete, of the records that come back with one it brings back. */
  alongside?: (ids: readonly string[]) => Promise<void>;
  /** The store the checkpoint is kept in: the org's lock, and the checkpoint's last rewind. */
  store: Pick<OrgCheckpointStore, 'lock' | 'update'>;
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
  /** Asked before the first delete when the user may not delete some objects' records. */
  onUndeletable?: RunRemovalOptions['onUndeletable'];
  /**
   * Told, once its gate let it through and before its first write, the
   * records it is about to bring back per object — what the rewind deleted,
   * and what went with it —: what the storage gates of other runs into the
   * org take off until it ends, as `RewindDeps.onWriting` is told.
   */
  onWriting?: (adds: ReadonlyArray<{ objectApiName: string; records: number }>) => void;
  onProgress?: (progress: UndoProgress) => void;
  /** Stops the undo before its next call to the org. */
  signal?: AbortSignal;
  /** This machine's clock: when the checkpoint is told it was undone. */
  now?: () => Date;
  /**
   * Mute the org's automation for the undo, asked (`muteAutomation`), as a
   * rewind does (`RewindDeps.mute`). Not given, nothing is muted.
   */
  mute?: MuteOfWrites;
}

/** What an undo is asked. */
export interface UndoCheckpointRequest extends SinceAccepted {
  checkpoint: OrgCheckpoint;
  /** The checkpoint's folder: the rewind's journal is in it. */
  folder: CheckpointFolder;
  /** How the user knows the org: its alias, else its username. */
  orgName: string;
  /** The org as the registry holds it; undefined when it holds none, which the guard refuses. */
  registered: OrgTypeAndEdition | undefined;
  /** The user SandForge connects as. */
  username: string;
  /** The rewind to take back: the checkpoint's last. */
  rewindId: string;
  /** Undo even though the org runs automation as the undo writes. */
  acceptAutomation: boolean;
  /**
   * Undo even though the org delivers every email its automation sends, or
   * would not say whether it does, and what still runs as the undo writes
   * sends some (`EMAILS_DELIVERED`). Not given, not accepted; never lifted by
   * `acceptAutomation`.
   */
  acceptEmails?: boolean;
  /**
   * Whether the undo could have been asked to mute the org's automation, as
   * the page and the command line can: not muting, its refusal for the
   * emails names what the mute keeps quiet.
   */
  canMute?: boolean;
}

/** How an undo ended: what it did and what still differs, or the refusal it met before writing. */
export type UndoCheckpointOutcome =
  | {
      undone: true;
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
      undone: false;
      refusal: CheckpointRefusal;
      /**
       * What else its gate refused it for, once what it writes was read, in
       * order: its emails past a daily limit or delivered, beside its
       * automation. Absent when the refusal is the only one.
       */
      alsoRefused?: CheckpointRefusal[];
    };

/** Why an undo ended before it wrote anything: it was stopped. Nothing was written. */
export class UndoStopped extends Error {
  constructor() {
    super('The undo was stopped before it wrote anything to the org.');
    this.name = 'UndoStopped';
  }
}

/** What a refusal before the first write did not do. */
const NOTHING_WRITTEN = 'No record was written.';

/**
 * What lifts an undo's refusal for the org's automation, in the panel's
 * words: the command line says its flag in their place.
 */
export const UNDO_AUTOMATION_LIFTED_BY = 'accept that it runs to undo the rewind all the same';

/** A record by its first fifteen characters. */
function keyOf(id: string): string {
  return id.slice(0, 15);
}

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

/**
 * The refusal of an undo, read object by object, that would take back what
 * a rewind did to objects its user no longer holds whole, or a rewind made as
 * another user: nothing when it may go. See the module's comment.
 */
export function undoAccessRefusal(
  access: ActAccess,
  rewound: { users: readonly string[]; objects: readonly string[] },
  username: string,
): CheckpointRefusal | undefined {
  if (access.kind === 'org') return undefined;
  const ownKey = access.userKey;
  if (rewound.users.some((user) => user.slice(0, 15) !== ownKey)) {
    return {
      code: 'PERMISSIONS',
      message:
        `This rewind was made as another user than ${username}: what it deleted is that user's ` +
        'deletion in the recycle bin, which Salesforce brings back only for a user with View ' +
        'All Data and Modify All Data. Undo it as the user it was made as, or as a user with ' +
        `View All Data and Modify All Data. ${NOTHING_WRITTEN}`,
    };
  }
  const notHeld = rewound.objects.flatMap((objectApiName) => {
    const why = access.notHeld.get(objectApiName);
    return why === undefined ? [] : [`${objectApiName}: ${why}`];
  });
  if (notHeld.length === 0) return undefined;
  return {
    code: 'PERMISSIONS',
    message:
      `Undo reverses what the rewind did to objects ${username} no longer holds whole ` +
      `(${notHeld.join('; ')}), and is not begun to be left part way. Undo it once the user has ` +
      'View All and Modify All on them again, or as a user with View All Data and Modify All ' +
      `Data. ${NOTHING_WRITTEN}`,
  };
}

/** A refusal under `code`. */
function refusedWith(code: CheckpointRefusalCode, message: string): UndoCheckpointOutcome {
  return { undone: false, refusal: { code, message } };
}

/** The refusal of an undo while a take, a rewind or another undo of the org holds its lock. */
export function undoLockedRefusal(orgName: string, holder: OrgLockHolder): CheckpointRefusal {
  const what =
    holder.operation === 'take'
      ? `A checkpoint of ${orgName} is being taken`
      : holder.operation === 'rewind'
        ? `A rewind is writing to ${orgName}`
        : holder.operation === 'undo'
          ? `An undo is writing to ${orgName}`
          : `SandForge is deleting checkpoints of ${orgName}`;
  return {
    code: 'RUN_WRITING',
    message:
      `${what} (process ${holder.pid} on ${holder.host}): undo the rewind once it has ended. ` +
      'No record was read or written.',
  };
}

/**
 * The refusal of an undo whose writes fire the org's automation, not
 * accepted, and what of it sends emails that were not counted: an undo has
 * no preview to have said it.
 */
export function undoAutomationRefusal(
  orgName: string,
  automation: ForgeTargetAutomation,
  steps: ForgeRemovalSteps,
  emailsUncounted: string | undefined,
): CheckpointRefusal {
  const fired = firedOnRemovalStepsOf(automation, steps);
  const objects = [...new Set(fired.map((each) => each.objectApiName))];
  // An order set back to Draft before it goes is said: that update fires too.
  const drafts = (steps.setToDraft ?? []).length > 0 ? ', sets an order back to Draft' : '';
  const what =
    fired.length > 0
      ? `${firedCount(fired)} flow(s), trigger(s) or rule(s) of ${objects.join(', ')} run as the ` +
        `undo brings records back, gives them their values back${drafts} or sends them back ` +
        'to the recycle bin'
      : 'what runs as the undo writes could not all be read, so automation may run';
  return {
    code: 'AUTOMATION',
    message:
      `${orgName}: ${what}. ${emailsUncountedWords('undo', emailsUncounted)}Undo refused; ` +
      `${UNDO_AUTOMATION_LIFTED_BY}. ${NOTHING_WRITTEN}`,
  };
}

/**
 * The files the undo brings back from the recycle bin — those the rewind
 * deleted — and the bytes they take once back, read by their ids from the
 * bin: the rewind deleted files created since, which the checkpoint holds no
 * size of. A file the read does not find counts no bytes.
 */
async function bringBackFiles(
  org: Pick<RewindOrg, 'queryDeleted'>,
  plans: Pick<SpooledUndoPlans, 'bringBack'>,
): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  for await (const ids of plans.bringBack.pages(FILE_OBJECT)) {
    files += ids.length;
    for (const list of idLists(ids, RECORDS_PER_CALL)) {
      const answer = await org.queryDeleted(
        `SELECT Id, ContentSize FROM ${FILE_OBJECT} WHERE Id IN (${list}) AND IsDeleted = true`,
      );
      for (const row of answer.records as Array<{ ContentSize?: unknown }>) {
        if (typeof row.ContentSize === 'number') bytes += row.ContentSize;
      }
    }
  }
  return { files, bytes };
}

/** How the undo ended, as a rewind's result says it: unstable when someone else changed what it gave back. */
function statusOf(outcome: UndoRewindOutcome, residual: readonly RewindResidual[]): RewindStatus {
  if (outcome.status === 'cancelled' || outcome.status === 'failure') return outcome.status;
  if (residual.some((entry) => entry.reason === 'changedDuringRewind')) return 'unstable';
  return outcome.status;
}

/**
 * Whether the org refused part of what the undo set out to take back, or a
 * stop kept it from it: what another undo takes up. Not what someone changed
 * since the rewind, nor what the recycle bin no longer holds.
 */
function leftToUndo(
  outcome: Pick<UndoRewindOutcome, 'deleted' | 'restored' | 'undeleted' | 'files'>,
): boolean {
  return (
    [...outcome.deleted, ...outcome.restored, ...outcome.undeleted].some(
      (object) => object.refused > 0 || (object.notReached ?? 0) > 0,
    ) || (outcome.files?.linksRefused ?? 0) > 0
  );
}

/** When the rewind `rewindId` of `checkpoint` ended; undefined of one stopped part way. */
function rewindEndOf(
  { lastRewind }: Pick<OrgCheckpoint, 'lastRewind'>,
  rewindId: string,
): string | undefined {
  return lastRewind?.rewindId === rewindId ? lastRewind.endedAt : undefined;
}

/**
 * What still differs once the undo was through, as a rewind names it: of the
 * records of an object whose last change is by the undo's own users, kept by
 * the org's automation; of those another user changed, changed during it,
 * naming that user when one alone did.
 */
function residualOf(
  residual: readonly UndoResidual[],
  owners: ReadonlySet<string>,
): RewindResidual[] {
  return residual.map((object) => {
    if (object.reason !== undefined) {
      return {
        objectApiName: object.objectApiName,
        reason: object.reason,
        count: object.count,
        ids: [...object.ids],
        ...(object.message !== undefined ? { message: object.message } : {}),
      };
    }
    const others = Object.keys(object.by).filter((by) => !owners.has(keyOf(by)));
    if (others.length === 0) {
      return {
        objectApiName: object.objectApiName,
        reason: 'automation',
        count: object.count,
        ids: [...object.ids],
      };
    }
    const named = others.length === 1 && others[0] !== 'unknown' ? others[0] : undefined;
    return {
      objectApiName: object.objectApiName,
      reason: 'changedDuringRewind',
      ...(named !== undefined ? { by: named } : {}),
      count: object.count,
      ids: [...object.ids],
    };
  });
}

/**
 * Undo a rewind: see the module's comment.
 *
 * @returns What it did and what still differs, stopped part way included;
 *   or the refusal a guard or a gate gave, with nothing written.
 * @throws {UndoStopped} When it was stopped before it wrote anything.
 * @throws {CheckpointStoreError} When the rewind's journal is not kept or
 *   cannot be read: nothing is sent.
 * @throws When a call to the org failed outright: the journal keeps what the
 *   undo did, and the next undo takes up the rest.
 */
export async function undoCheckpoint(
  deps: UndoCheckpointDeps,
  request: UndoCheckpointRequest,
): Promise<UndoCheckpointOutcome> {
  const { checkpoint, folder, orgName, rewindId } = request;
  const signal = deps.signal;
  const now = deps.now ?? (() => new Date());
  const stopped = (): boolean => signal?.aborted === true;
  const progress = (percentage: number, step: string): void =>
    deps.onProgress?.({ percentage, step });
  const count = counted(deps.org, deps.undelete);
  // The user the guard reads object by object, when it does.
  let readAs: string | undefined;
  const guard = await guardCheckpoint(
    guardConnectionOf(count.org),
    {
      act: 'undo',
      orgName,
      registered: request.registered,
      username: request.username,
      organizationId: checkpoint.org.organizationId,
      customSettings: holdsCustomSettings(checkpoint),
    },
    { userId: async () => (readAs = await count.org.userId()) },
  );
  if (!guard.allowed) return { undone: false, refusal: guard.refusal };
  const locked = deps.store.lock(checkpoint.org.organizationId, 'undo', checkpoint.checkpointId);
  if ('busy' in locked) return { undone: false, refusal: undoLockedRefusal(orgName, locked.busy) };
  try {
    const writing = await deps.runWriting?.(guard.org.id);
    if (writing !== undefined) return refusedWith('RUN_WRITING', writing);
    const left = await callsLeft({ folder, rewindId });
    const undoes = { folder, rewindId, orgName, org: count.org, now, left };
    const underway = await rewindUnderway(undoes, NOTHING_WRITTEN);
    if (underway) return { undone: false, refusal: underway };
    // So may it a call of another run, over the records the undo puts back, or
    // one of the rewind the network broke, which went again after its journal
    // named it; not one of an undo it takes up, which wrote the same values.
    const undoId = `undo of ${rewindId}`;
    const [ofRun] = await runsUnderway({
      organizationId: checkpoint.org.organizationId,
      notOf: undoId,
      orgName,
      org: count.org,
      act: 'undo',
      nothingDone: NOTHING_WRITTEN,
      takes: { checkpoint, bodies: new Map() },
      now,
    });
    if (ofRun) return { undone: false, refusal: ofRun };
    const budget = await readBudget(count.org, orgName);
    if (stopped()) throw new UndoStopped();

    progress(5, 'Reading what the rewind did');
    // What it takes back, per object, read from the journal on disk and let
    // go: the undo reads its plans again as it writes.
    const plans = await undoPlansOf(folder, rewindId, checkpoint.objects);
    const rewound = rewoundObjects(plans);
    const along = plans.goesWithParent.objects;
    // What it brings back, and what comes back with it, per object.
    const adds = new Map<string, number>();
    for (const { objectApiName, count } of [
      ...plans.bringBack.objects,
      ...plans.comesWithParent.objects,
    ]) {
      if (count > 0) adds.set(objectApiName, (adds.get(objectApiName) ?? 0) + count);
    }
    // What the rewind made again goes to the bin too, and is said so.
    const sending =
      plans.remade.keys.size > 0
        ? 'Sending back to the recycle bin what the rewind brought back, and deleting again what ' +
          'it made again'
        : 'Sending back to the recycle bin what the rewind brought back';
    const namesOf = (spooled: ReadonlyArray<{ objectApiName: string; count: number }>): string[] =>
      spooled.filter((object) => object.count > 0).map((object) => object.objectApiName);
    // What goes back to the bin with its parent runs nothing of its own:
    // Salesforce ran neither the trigger nor the flow of a task deleted with
    // its contact, nor of a contact deleted with its account (GC3, GC4).
    // A link removed again is a delete, one inserted again an insert, one
    // shared again an update: what a trigger on links runs on.
    const links = plans.links;
    const linked = (writes: number): string[] => (writes > 0 ? [FILE_LINK_OBJECT] : []);
    // An order the rewind made again, past Draft, it sets back to Draft
    // before it deletes it, the one way the platform deletes one: an update,
    // which a flow on an order's update fires on. Not listed, an undo of a
    // rewind that had made an activated order again sent it unasked. One the
    // rewind brought back gets its Draft from before back with what the
    // rewind wrote over, an update of the give-back's.
    const drafted = plans.remade.objects.filter(
      ({ objectApiName, count }) => count > 0 && setBackToDraftOf([objectApiName]).length > 0,
    );
    const steps: ForgeRemovalSteps = {
      bringBack: namesOf(plans.bringBack.objects),
      giveBack: [...namesOf(plans.giveBack.objects), ...linked(links?.share.count ?? 0)],
      ...(drafted.length > 0 ? { setToDraft: namesOf(drafted) } : {}),
      delete: [...new Set([...namesOf(plans.remove.objects), ...linked(links?.remove.count ?? 0)])],
      ...((links?.reinsert.count ?? 0) > 0 ? { recreate: [FILE_LINK_OBJECT] } : {}),
    };
    let files: { files: number; bytes: number };
    // What DataOps masked or erased since the rewind that the undo brings back.
    let since: ChangedSince;
    let sinceList: ChangedSince;
    try {
      since = await changedSinceRewind(folder, rewindId, plans, checkpoint.objects);
      sinceList = await changedAfterList(
        folder,
        rewindId,
        plans,
        checkpoint.objects,
        since,
        request,
      );
      files = await bringBackFiles(count.org, plans);
    } finally {
      await plans.dispose();
    }
    // The files the rewind deleted take file storage again once back: past
    // what the org has left, nothing is written.
    const overStorage = fileStorageRefusal('undo', files, budget.fileStorage?.remaining, orgName);
    if (overStorage) return { undone: false, refusal: overStorage };
    const objects = [
      ...new Set([
        ...(steps.bringBack ?? []),
        ...(steps.giveBack ?? []),
        ...(steps.setToDraft ?? []),
        ...(steps.delete ?? []),
        ...(steps.recreate ?? []),
      ]),
    ];
    // Read object by object, its user's own rewind alone, every object it
    // takes back still held whole.
    let access: ActAccess;
    try {
      access = await actAccessOf({
        grants: guard.grants,
        ...(readAs !== undefined ? { userId: readAs } : {}),
        username: request.username,
        checkpoint,
        reader: compositeReader(count.org, signal),
      });
    } catch (err: unknown) {
      if (err instanceof OrgReadStopped || stopped()) throw new UndoStopped();
      throw err;
    }
    const rewindUsers = async (): Promise<string[]> =>
      (await readRewindJournal(folder, rewindId)).passes.map((pass) => pass.userId);
    if (access.kind === 'perObject') {
      const refusal = undoAccessRefusal(
        access,
        { users: await rewindUsers(), objects },
        request.username,
      );
      if (refusal) return { undone: false, refusal };
    }
    // What it brings back deeper than its journal names, as the bin holds it.
    const deeper = await deeperInBin({
      org: count.org,
      folder,
      plans,
      held: checkpoint.objects,
      users: rewindUsers,
      endedAt: rewindEndOf(checkpoint, rewindId) ?? now().toISOString(),
      access,
    });
    since = sinceWithDeeper(since, deeper);
    sinceList = sinceWithDeeper(sinceList, deeper);
    let automation: ForgeTargetAutomation | undefined;
    if (objects.length > 0 && deps.readAutomation) {
      try {
        automation = await deps.readAutomation(objects);
      } catch (err: unknown) {
        automation = automationUnread(objects, extractErrorMessage(err));
      }
      // Read through the host's own reader: counted as it says it sent them.
      count.add(automation.requests);
    }
    // Asked to mute, the undo plans it from what it read, and its gate asks
    // only for what still runs; refused, it writes nothing, and the gates
    // after it judge what runs as the mute's plan would leave it, as a
    // rewind's do (`muteOfSteps`).
    const read = automation;
    const muting = objects.length > 0 ? await muteOfSteps(deps.mute, automation, steps) : {};
    const muteRefused = 'refusal' in muting ? muting : undefined;
    const runMute = 'refusal' in muting ? undefined : muting.mute;
    if (muting.automation) automation = muting.automation;
    const plan = muteRefused ? muteRefused.plan : runMute?.plan;
    const acceptEmails = request.acceptEmails === true;
    // Whether the org delivers the emails of what still runs once the mute's
    // plan holds, read only when something may send one, as the user it
    // writes as, through the connection it counts.
    const emails =
      objects.length > 0 && read
        ? await actDeliverability({
            act: 'undo',
            orgName,
            automation: read,
            steps,
            ...(plan ? { plan } : {}),
            accepted: acceptEmails,
            mayMute: deps.mute === undefined && request.canMute === true,
            read: () => readEmailDeliverability(count.org),
          })
        : undefined;
    // What sends emails and could not be read is not counted below: the
    // acceptance of the automation covers it, and its refusal says so.
    const written = writtenByUndo(rewound, [], drafted);
    const uncounted = automation ? checkpointEmailsUncounted(written, automation) : undefined;
    // Every refusal of its gate, in order, each read from what is read
    // already: refused for its automation alone, an undo was refused for its
    // emails only once their automation was accepted.
    const predates = undoPredatesRefusal(orgName, since, request, NOTHING_WRITTEN, sinceList);
    const refusals: CheckpointRefusal[] = [
      ...(predates ? [predates] : []),
      ...(muteRefused ? [muteRefused.refusal] : []),
    ];
    if (
      automation &&
      !request.acceptAutomation &&
      (firedOnRemovalStepsOf(automation, steps).length > 0 ||
        blindedBy(automation.unread) ||
        uncounted !== undefined)
    ) {
      refusals.push(undoAutomationRefusal(orgName, automation, steps, uncounted));
    }
    const cost = undoEstimate({
      objects: checkpoint.objects,
      rewound,
      along,
      comingAlong: plans.comesWithParent.objects,
      automationRequests: 0,
    });
    // The read of the deliverability and the lease of its mute named apart
    // from the undo's own requests: the lease, sent through a connection of
    // its own as the undo writes, was counted nowhere.
    const deliverability = deliverabilityPartOf(emails?.ofRun);
    const overBudget = budgetRefusal(
      'undo',
      {
        run:
          count.used() -
          (deliverability.deliverability ?? 0) +
          cost.apiRequests +
          readsOfCallsLeft(left),
        ...deliverability,
        ...mutePartOf(plan),
      },
      budget,
      orgName,
    );
    if (objects.length > 0 && overBudget) refusals.push(overBudget);
    // The emails its writes make the org send, against what it has left of
    // each daily limit: past them, no box lifts the refusal.
    const overEmails = automation
      ? emailsRefusal('undo', checkpointEmails(written, automation, budget.emails), orgName)
      : undefined;
    if (objects.length > 0 && overEmails) refusals.push(overEmails);
    // Where the org delivers them all or would not say, written only once
    // they were accepted, which the acceptance of the automation never is.
    if (emails?.refusal) refusals.push(emails.refusal);
    const [refused, ...alsoRefused] = refusals;
    if (refused) {
      return {
        undone: false,
        refusal: refused,
        ...(alsoRefused.length > 0 ? { alsoRefused } : {}),
      };
    }
    if (stopped()) throw new UndoStopped();

    // The user it writes as: what it gave back that this user, or the org's
    // Automated Process, changed again since is its own automation's doing.
    const userId = await count.org.userId();
    const owners = new Set(rewindWriters(checkpoint.takenBy, userId).map(keyOf));
    // What it brings back takes data storage again, which another run's
    // storage gate into the org would read as room left until the org counts
    // it: told before the first write, as those runs tell theirs.
    deps.onWriting?.([...adds].map(([objectApiName, records]) => ({ objectApiName, records })));
    progress(20, 'Bringing back what the rewind deleted and giving back what it wrote over');
    let muted: MutedAutomation | undefined;
    let undone: UndoRewindOutcome | { relit: CheckpointRefusal };
    try {
      undone = await heldWhile<UndoRewindOutcome | { relit: CheckpointRefusal }>(
        runMute,
        `undo ${checkpoint.checkpointId} ${rewindId}`,
        async (held) => {
          // The lease read back against its plan: a set it does not hold
          // leaves a sender running that no one was asked about.
          const relit =
            held && plan && read && emails
              ? afterLeaseEmailsRefusal({
                  act: 'undo',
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
          if (relit) return { relit };
          // What it gives back may be masked: read as the rewind ran, before
          // the masking's own restore gave its values back.
          await markUndoBegun(
            folder,
            {
              undoes: rewindId,
              from: plans.beganAt,
              to: rewindEndOf(checkpoint, rewindId) ?? now().toISOString(),
              objects: [
                ...new Set([...objectsGivenBack(plans), ...deeper.found, ...deeper.unread]),
              ],
            },
            checkpoint.objects,
            { now: now() },
          );
          return undoRewind({
            folder,
            rewindId,
            lock: locked.lock,
            objects: checkpoint.objects,
            org: writesNoted(
              count.org,
              { by: 'undo', runId: undoId, orgId: async () => checkpoint.org.organizationId },
              { now },
            ),
            own: rewindWriters(checkpoint.takenBy, userId),
            readsChanges: changesInComposites(compositeReader(count.org)),
            undelete: count.undelete,
            ...(deps.alongside ? { alongside: deps.alongside } : {}),
            // Half of what the requests it read leave past its own, for the
            // calls a limit of the org's automation has it send smaller.
            splitting: limitSplitting(
              splitAllowanceOf(budget.remaining, count.used() + cost.apiRequests),
            ),
            ...(signal ? { signal } : {}),
            ...(deps.onUndeletable ? { onUndeletable: deps.onUndeletable } : {}),
            onProgress: (settled, total, objectApiName) =>
              progress(
                20 + Math.round((70 * settled) / Math.max(total, 1)),
                `${sending}: ${objectApiName} ${settled} / ${total}`,
              ),
          });
        },
        (ended) => {
          muted = ended;
        },
      );
    } catch (err: unknown) {
      if (!isMuteRefusedError(err)) throw err;
      return {
        undone: false,
        refusal: { code: 'MUTE', message: `${err.message} No record was written.` },
      };
    }
    if ('relit' in undone) return { undone: false, refusal: undone.relit };
    const outcome = undone;
    const residual = [
      ...(await withUserNames(count.org, residualOf(outcome.residual, owners))),
      ...heldResidual(outcome.held ?? []),
    ];
    const status = statusOf(outcome, residual);
    const notes = [
      ...outcome.notes,
      ...(await madeUnnamed(undoes, (id) => plans.remade.keys.has(id))),
    ];
    if (status !== 'cancelled' && status !== 'failure') {
      const undoneAt = now().toISOString();
      if (leftToUndo(outcome)) {
        notes.push(
          'The org refused part of this undo, which stays offered: undo again once what refused ' +
            'it is lifted, and it reverses what is left.',
        );
      } else {
        try {
          await deps.store.update(checkpoint.checkpointId, (held) =>
            held.lastRewind?.rewindId === rewindId
              ? { ...held, lastRewind: { ...held.lastRewind, undoneAt } }
              : held,
          );
        } catch (err: unknown) {
          notes.push(
            `The checkpoint could not be told the rewind was undone (${extractErrorMessage(err)}): ` +
              'its list may still offer to undo it.',
          );
        }
      }
      // The org's ledger outlives the checkpoint: the runs the rewind took back are marked undone.
      const note = await noteRewindUndone({
        folder,
        lock: locked.lock,
        checkpoint,
        rewindId,
        status,
        undoneAt,
      });
      if (note !== undefined) notes.push(note);
    }
    if (outcome.takenBackWhole) {
      try {
        await markUndoEnded(folder, rewindId, { now: now() });
      } catch (err: unknown) {
        notes.push(
          'That the undo reversed all the rewind did could not be kept on this machine ' +
            `(${extractErrorMessage(err)}): a later rewind may name fields as masked by DataOps ` +
            'that hold their values from before again.',
        );
      }
    }
    const used = count.used();
    return {
      undone: true,
      result: {
        checkpointId: checkpoint.checkpointId,
        rewindId,
        status,
        deleted: outcome.deleted,
        ...(outcome.remade ? { remade: outcome.remade } : {}),
        ...(outcome.carriedAlone ? { carriedAlone: outcome.carriedAlone } : {}),
        ...(outcome.wentAlong ? { wentAlong: outcome.wentAlong } : {}),
        ...(outcome.cameBackAlong ? { cameBackAlong: outcome.cameBackAlong } : {}),
        restored: outcome.restored,
        undeleted: outcome.undeleted,
        ...(outcome.userNames ? { userNames: outcome.userNames } : {}),
        ...(outcome.keptAsChanged ? { keptAsChanged: outcome.keptAsChanged } : {}),
        ...(outcome.typedSinceStop ? { typedSinceStop: outcome.typedSinceStop } : {}),
        ...(outcome.files ? { files: outcome.files } : {}),
        residual,
        passes: 1,
        apiRequests: { used, leftToday: Math.max(0, budget.remaining - used) },
        finishedAt: outcome.finishedAt,
        ...(muted ? { mutedAutomation: muted } : {}),
      },
      notes,
      ...(emails?.gate.audit !== undefined ? { deliverability: emails.gate.audit } : {}),
    };
  } finally {
    locked.lock.release();
  }
}
