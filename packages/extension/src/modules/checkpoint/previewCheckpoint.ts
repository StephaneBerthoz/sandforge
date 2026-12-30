/**
 * The preview of a rewind to a checkpoint, as the panel asks for one: what
 * the rewind would delete, give back and bring back, read from the org now;
 * what the org runs as it writes; what it would cost; and the refusal it would
 * meet before writing. Nothing is written to the org.
 *
 * The guard comes first, as for every act of a checkpoint: an org it refuses
 * — a production org, another org than the checkpoint's, a user without View
 * All Data and Modify All Data who holds no object by its own permissions —
 * is not read further, and the refusal is given as the guard words it. The
 * day's limits are read next, once, before any record: the estimate says what
 * the rewind would leave the org. A user without the two is read object by
 * object (`rewindAccess.ts`), whoever took the checkpoint: an object the user
 * no longer holds whole is not read, and could not be read, with why. Tr is
 * read on the org's clock just before the diff.
 *
 * The rewind's estimate prices the reads of its fresh diff, its convergence
 * pass and its verify from what this read found — no fresh diff for a rewind
 * that acts on this preview as read (`reusesPreview`) —, and the children it reads
 * through each relationship from the describes this read already made: they
 * are kept as the diff reads them, never asked twice. The global describe the
 * diff reads, when its deletions reach outside the checkpoint, tells which of
 * those relationships lead to an object a person works in.
 *
 * What the org runs is read only when the rewind would write something, on
 * every object it would delete records of, give values back to or bring
 * records back to. A read of it that fails is said in its answer, as a part
 * of it left unread, and the diff is answered all the same: the rewind reads
 * it again before it writes, and refuses without it. The emails it sends as
 * the rewind writes are counted against the daily limits the org has left,
 * read with its requests (`rewindEmails.ts`): past them, the rewind is
 * refused. What sends emails and could not be read — a flow whose definition
 * the org refused, or a managed package hides — is named as not
 * counted, even when nothing else sends: what it sends is not known.
 * Whether the org delivers those emails at all is read once something that
 * runs may send one, with one line of anonymous Apex that sends nothing
 * (`rewindEmails.ts`), and answered beside them: where the org delivers
 * them, or would not say, the rewind is asked to send them (`acceptEmails`).
 *
 * Of a checkpoint that holds files, the files it brings back from the recycle
 * bin are held to the file storage the org has left, read with its requests:
 * a file in the bin takes none, and its undelete counts it again (P-A8), so
 * a rewind that would bring back more than is left is refused
 * (`FILE_STORAGE`) before it writes. The diff says what is left, and what the
 * files it deletes would take again, were Undo to bring them back.
 *
 * A preview of a rewind limited to some objects (`objects`) reads every
 * object all the same — the plan of a selection needs the classes of their
 * parents and children —, and answers the whole diff; its estimate, the
 * emails its writes send, the automation they fire and the refusal it would
 * meet are those of a rewind of the objects picked, the automation read on
 * every object that rewind writes to, as its own plan says
 * (`planSelection`): an object not picked among them for the children of it
 * that come back with a parent it brings back, deleted again.
 *
 * A preview told whether the rewind may delete the records outside a
 * checkpoint of picked objects created under its records (`acceptOutside`)
 * counts the emails of what that rewind writes as its plan says: not asked,
 * it keeps the records they hang from, which send nothing. One not told
 * counts both rewinds' emails, the second planned from the same reads.
 */

import {
  BYTES_PER_MB,
  removalStepsWrites,
  type CheckpointEmails,
  type CheckpointEstimate,
  type CheckpointRefusal,
  type ForgeTargetAutomation,
  type OrgCheckpoint,
  type OrgTypeAndEdition,
  type RewindDiff,
  type RewindSelectionPlan,
  type RunDeliverability,
} from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { workedObjects } from '../dataops/RecordRemoval.js';
import { muteLeaseRequests, planMute } from '../forge/AutomationMuteLease.js';
import { guardCheckpoint, type CheckpointGuardConnection } from './checkpointGuard.js';
import {
  FILE_LINK_OBJECT,
  FILE_OBJECT,
  FILE_VERSION_OBJECT,
  holdsCustomSettings,
} from './checkpointScope.js';
import { checkpointDescribeSchema, insertFieldsFrom, setAsideFields } from './checkpointFields.js';
import { compositeReader, type CompositeReader } from './compositeQueries.js';
import { AcceptedBefore } from './acceptedBefore.js';
import {
  changedSince,
  dataChangesOf,
  erasedSinceRefusal,
  maskedAsideOf,
  maskedSinceSaid,
  withMaskedAside,
} from './dataChangeMarks.js';
import {
  newFolderId,
  previewDirOf,
  type CheckpointFolder,
  type OrgCheckpointStore,
  type OrgLockHolder,
} from './OrgCheckpointStore.js';
import { actAccessOf } from './rewindAccess.js';
import { maskedInDoubt } from './maskedInDoubt.js';
import { keepMaskedShown } from './maskedShown.js';
import { deletedOutsideOf } from './relationsOutside.js';
import { objectsWrittenBy, rewindStepsOf, selectionDiff, unpickedActsOf } from './rewindBounds.js';
import { classFileOf, rewindDiff } from './rewindDiff.js';
import { nameDuplicateSets, setsNamed } from './rewindDuplicateSets.js';
import { maskedAfterList } from './sinceAccepted.js';
import { spooledRows } from './orgStreams.js';
import { readerByStamp } from './readerByStamp.js';
import { sayRequired, type RequiredAside } from './remadeRequired.js';
import { remakingUnderway } from './remakingUnderway.js';
import { diffOfPicked, planSelection, rewindWriters, snapshotRowsOf } from './rewindPlan.js';
import { SNAPSHOT_CHUNK_IDS } from './snapshotIndex.js';
import { muteOfSteps, type MuteOfWrites } from './rewindOrg.js';
import {
  actDeliverability,
  checkpointEmails,
  checkpointEmailsUncounted,
  emailsRefusal,
  writtenByDiff,
} from './rewindEmails.js';
import { readEmailDeliverability } from '../forge/targetDeliverability.js';
import {
  budgetRefusal,
  dependentRelationshipsOf,
  fileStorageRefusal,
  readBudget,
  relationshipsOf,
  rewindEstimate,
  type ObjectRelationships,
} from './rewindEstimate.js';
import { ASKED_FIRST_PAST, keepPointing, pointingCount } from './dependentsPointing.js';
import type { TakeOrg } from './takeCheckpoint.js';

/** What a preview works with. */
export interface PreviewDeps {
  /** The org, as a take reads it: queries and describes, its global describe and its clock. */
  org: TakeOrg;
  /** The store the checkpoint is kept in: who holds the org’s lock now, its other rewinds and its last. */
  store: Pick<OrgCheckpointStore, 'heldBy' | 'checkpointsOf'>;
  /**
   * What the org runs as records of `objects` are updated, deleted or
   * brought back. Not given, nothing of it is read.
   */
  readAutomation?: (objects: readonly string[]) => Promise<ForgeTargetAutomation>;
  /**
   * What else of this machine is writing to the org, said as a refusal names
   * it, or nothing: a rewind would be refused while it writes.
   */
  runWriting?: (organizationId: string) => Promise<string | undefined> | string | undefined;
  /** Stops the reads between two pages, two calls or two objects. */
  signal?: AbortSignal;
  /** This machine's clock: the preview's id. */
  now?: () => Date;
  /**
   * How the rewind's mute is planned (`RewindDeps.mute`), for a preview asked
   * with `muteAutomation`: asked of the org — what it is, whether the user may
   * assign permission sets — as the rewind asks it before it writes, nothing
   * assigned. Its refusal is the one the rewind would meet. Not given, the
   * mute is planned from the read alone, and nothing of it is refused.
   */
  mute?: MuteOfWrites;
}

/** What a preview is asked. */
export interface PreviewRequest {
  checkpoint: OrgCheckpoint;
  /** The checkpoint's folder: its snapshot, index and bin, and where the preview keeps its reads. */
  folder: CheckpointFolder;
  /** How the user knows the org: its alias, else its username. */
  orgName: string;
  /** The org as the registry holds it; undefined when it holds none, which the guard refuses. */
  registered: OrgTypeAndEdition | undefined;
  /** The user SandForge connects as. */
  username: string;
  /**
   * The objects of the checkpoint a rewind would be limited to, by their API
   * names as the checkpoint holds them: see the module's comment. Absent,
   * every object.
   */
  objects?: readonly string[];
  /**
   * Whether the rewind that follows acts on this preview as it read the org
   * (`RewindRequest.reusesPreview`): the command line's, which shows the
   * preview and rewinds in the same command, and a pipeline's Rewind step,
   * which reads its own. Its estimate then counts no fresh read of the org,
   * which that rewind never makes; the panel's rewind, which reads the org
   * again, is priced with that read.
   */
  reusesPreview?: boolean;
  /**
   * Whether the rewind that follows is asked to mute the org's automation:
   * the emails it counts, those it could not count, whether the org delivers
   * them and the refusal it would meet are then those of what still runs, as
   * the rewind's own gate judges them, and a mute the org would refuse is
   * that refusal (`PreviewDeps.mute`). `automation` stays the org's as read,
   * which the mute is planned from. Nothing is assigned.
   */
  muteAutomation?: boolean;
  /**
   * Whether the rewind that follows is asked to delete, with the records of a
   * checkpoint of picked objects it deletes, the records outside it created
   * under them (`RewindRequest.acceptOutside`). Said, the emails it counts,
   * those it could not count, whether the org delivers them and the refusal
   * it would meet are those of what that rewind writes, as its own plan says:
   * not asked, it keeps the records they hang from, and sends nothing for
   * them. Absent, those of every record it would delete, and beside them
   * those of the rewind that keeps them (`emailsKeepingOutside`): the page
   * asks before its box is ticked or not.
   */
  acceptOutside?: boolean;
  /**
   * Whether the rewind that follows is asked to give back the fields a
   * masking of DataOps wrote over since the checkpoint
   * (`RewindRequest.acceptUnmask`): said, the diff compares them as the
   * rewind then does. Absent, they are set aside, named in the diff
   * (`RewindDiff.maskedSince`).
   */
  acceptUnmask?: boolean;
  /**
   * With {@link acceptUnmask}, the `at` of the list that was accepted
   * (`RewindRequest.maskedShownAt`): a masking that ended later has them all
   * set aside, as the rewind would be refused for it, and named in a new list.
   */
  maskedShownAt?: string;
  /**
   * Whether the rewind that follows is asked to rewind all the same after an
   * erasure of DataOps since the checkpoint (`RewindRequest.acceptErased`):
   * not said, the refusal it would meet is that one.
   */
  acceptErased?: boolean;
}

/** How a preview ended, when it was not stopped and did not fail. */
export type PreviewOutcome =
  | {
      previewed: true;
      diff: RewindDiff;
      /** Absent when the rewind would write nothing. */
      automation?: ForgeTargetAutomation;
      /** The emails its writes make the org send, per daily limit; absent when none. */
      emails?: CheckpointEmails[];
      /**
       * Asked without being told whether the rewind may delete the records
       * outside a checkpoint of picked objects made since under records it
       * deletes (`acceptOutside`), as the page asks: the emails of the rewind
       * that keeps the records they hang from, counted as `emails` are, an
       * empty list when it sends none; `emails` are then those of the rewind
       * that deletes them along. Absent when nothing outside hangs from
       * what it deletes, or when it was told.
       */
      emailsKeepingOutside?: CheckpointEmails[];
      /**
       * Why the emails of what fires as it writes were not all counted: what
       * of the org's automation that sends them could not be read. Absent
       * when every one was.
       */
      emailsUncounted?: string;
      /**
       * What still runs as it writes that may send an email, and whether the
       * org delivers them, read only when something may: absent when nothing
       * sends, or it would write nothing. Not a refusal: the rewind is asked
       * to send them (`acceptEmails`), as it is asked for its automation.
       */
      deliverability?: RunDeliverability;
      estimate: CheckpointEstimate;
      /** The refusal the rewind would meet before writing, when it would meet one. */
      refusal?: CheckpointRefusal;
    }
  | { previewed: false; refusal: CheckpointRefusal };

/** What a rewind did not do, as each refusal it would meet ends. */
const NOTHING_WRITTEN = 'No record would be read or written.';

/** The refusal a rewind would meet while a take, another rewind or an undo of the org holds its lock. */
export function previewLockedRefusal(orgName: string, holder: OrgLockHolder): CheckpointRefusal {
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
    message: `${what} (process ${holder.pid} on ${holder.host}): rewind once it has ended. ${NOTHING_WRITTEN}`,
  };
}

/**
 * {@link guardCheckpoint}'s view of the org: it reads the answer's records
 * and next pages, nothing else of jsforce's query.
 */
function guardConnectionOf(org: TakeOrg): CheckpointGuardConnection {
  return {
    query: (soql: string) => org.query(soql),
    queryMore: (nextRecordsUrl: string) => org.queryMore(nextRecordsUrl),
  } as unknown as CheckpointGuardConnection;
}

// The objects a rewind would write to, as its bounds read them too.
export { objectsWrittenBy };

/** The files a rewind brings back from the recycle bin: on their own, or as another user's file the snapshot could not read. */
function filesBroughtBack(diff: Pick<RewindDiff, 'objects'>): number {
  const files = diff.objects.find((object) => object.objectApiName === FILE_OBJECT);
  if (files === undefined) return 0;
  const back = files.toBringBack;
  return back.inBin + back.withParent + back.deletedWhileTaken;
}

/** What a read of the org's automation that failed answers: each part it reads left unread, and why. */
function automationUnread(objects: readonly string[], reason: string): ForgeTargetAutomation {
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
 * The fields of an object the rewind sets aside that the org makes no record
 * without. The object described in full, once, when it holds a field set
 * aside: asked by the diff whether it changed since the take, the org answers
 * that it did not, with no describe.
 */
async function requiredOf(
  checkpoint: OrgCheckpoint,
  objectApiName: string,
  kept: { reader: CompositeReader; bodies: Map<string, unknown> },
): Promise<RequiredAside[]> {
  const { ignoredFields, objects } = checkpoint;
  const fields = objects.find((object) => object.objectApiName === objectApiName)?.fields ?? [];
  if (setAsideFields(objectApiName, fields, ignoredFields).length === 0) return [];
  if (!kept.bodies.has(objectApiName)) await kept.reader.describe(objectApiName);
  const parsed = checkpointDescribeSchema.safeParse(kept.bodies.get(objectApiName));
  if (!parsed.success) throw new Error(`The org gave no describe of ${objectApiName}.`);
  return insertFieldsFrom(objectApiName, fields, ignoredFields, parsed.data).required;
}

/** The records of an object the preview kept in `previewDir` counts to make again, as the checkpoint holds them. */
async function* remadeRows(
  checkpoint: OrgCheckpoint,
  folder: CheckpointFolder,
  previewDir: string,
  objectApiName: string,
): AsyncGenerator<Record<string, unknown>> {
  const held = snapshotRowsOf(checkpoint, folder);
  let ids: string[] = [];
  for await (const row of spooledRows(classFileOf(previewDir, objectApiName, 'toRecreate'))) {
    if (ids.push(String(row.Id)) < SNAPSHOT_CHUNK_IDS) continue;
    yield* held(objectApiName, ids);
    ids = [];
  }
  yield* held(objectApiName, ids);
}

/**
 * A reader that keeps every describe it is answered in full, by object, and
 * the org's global describe once read: the relationships the estimate counts.
 */
function keepingDescribes(
  org: TakeOrg,
  reader: CompositeReader,
): {
  reader: CompositeReader;
  describeGlobal: () => Promise<unknown>;
  bodies: Map<string, unknown>;
  global: () => Promise<unknown> | undefined;
} {
  const bodies = new Map<string, unknown>();
  let global: Promise<unknown> | undefined;
  return {
    bodies,
    global: () => global,
    describeGlobal: () => (global ??= org.describeGlobal()),
    reader: {
      lane: () => reader.lane(),
      tooling: (soql) => reader.tooling(soql),
      calls: () => reader.calls(),
      describe: async (objectApiName, modifiedSince) => {
        const answer = await reader.describe(objectApiName, modifiedSince);
        if ('body' in answer) bodies.set(objectApiName, answer.body);
        return answer;
      },
    },
  };
}

/**
 * Preview a rewind to a checkpoint: see the module's comment.
 *
 * @returns What the rewind would do, cost and meet; or the guard's refusal,
 *   with nothing read but what the guard asked.
 * @throws {OrgReadStopped} When it was stopped.
 * @throws When a read failed, or the org did not say what it has left today.
 */
export async function previewCheckpoint(
  deps: PreviewDeps,
  given: PreviewRequest,
): Promise<PreviewOutcome> {
  const { org, signal } = deps;
  const { orgName } = given;
  // What DataOps masked and erased since: the fields masked set aside unless
  // the rewind is to give them back, as the rewind itself sets them aside. A
  // yes said to a list a masking ended after is not one to the list it names.
  const marks = await dataChangesOf(given.folder);
  const changed = changedSince(marks, given.checkpoint);
  // What the rewind this one would take up was accepted, if any, is not asked
  // again, and is said.
  const accepted = await AcceptedBefore.of(deps.store, given.folder, given.checkpoint);
  const request = accepted.withSince(given, marks, changed, given.checkpoint);
  const unmask =
    request.acceptUnmask === true &&
    maskedAfterList(marks, request.checkpoint, request) === undefined;
  // The user the guard reads object by object, when it does.
  let userId: string | undefined;
  const guard = await guardCheckpoint(
    guardConnectionOf(org),
    {
      act: 'preview',
      orgName,
      registered: request.registered,
      username: request.username,
      organizationId: request.checkpoint.org.organizationId,
      customSettings: holdsCustomSettings(request.checkpoint),
    },
    { userId: async () => (userId = await org.userId()) },
  );
  if (!guard.allowed) return { previewed: false, refusal: guard.refusal };

  const budget = await readBudget(org, orgName);
  const kept = keepingDescribes(
    org,
    readerByStamp(compositeReader(org, signal), request.checkpoint.objects),
  );
  const access = await actAccessOf({
    grants: guard.grants,
    ...(userId !== undefined ? { userId } : {}),
    username: request.username,
    checkpoint: request.checkpoint,
    reader: kept.reader,
  });
  // Of the fields masked, those a value from before would be written back in.
  const masked = await maskedInDoubt({
    checkpoint: request.checkpoint,
    folder: request.folder,
    marks,
    ...changed,
    reader: kept.reader,
    org,
    ...(deps.now ? { now: deps.now } : {}),
  });
  const checkpoint = withMaskedAside(request.checkpoint, masked, unmask);
  const readAt = await org.serverTime();
  const previewId = newFolderId('pv', (deps.now ?? (() => new Date()))());
  // What the bin holds that a masking since may not have reached stays there.
  const maskedAside = maskedAsideOf(masked, unmask);
  const diff = await rewindDiff({
    checkpoint,
    folder: request.folder,
    reader: kept.reader,
    describeGlobal: kept.describeGlobal,
    previewId,
    readAt,
    queryAllFiles: guard.queryAllFiles,
    access,
    ...(maskedAside !== undefined ? { maskedAside } : {}),
    ...(signal ? { signal } : {}),
  });
  const maskedSince = maskedSinceSaid(masked, unmask);
  if (maskedSince) diff.maskedSince = maskedSince;
  // The rewind holds to it, whatever changes in the org meanwhile.
  await keepMaskedShown(previewDirOf(request.folder, previewId), marks, maskedSince);
  if (changed.erasedSince) diff.erasedSince = changed.erasedSince;
  // Of the records it counts to make again, those the org makes only with a
  // field the rewind sets aside: announced as the others, they were refused.
  await sayRequired({
    diff,
    masked: maskedAside,
    requiredOf: (objectApiName) => requiredOf(checkpoint, objectApiName, kept),
    rowsToRemake: (objectApiName) =>
      remadeRows(
        checkpoint,
        request.folder,
        previewDirOf(request.folder, previewId),
        objectApiName,
      ),
  });
  const storage = budget.fileStorage;
  if (diff.files !== undefined && storage !== undefined) {
    diff.files.storage.remaining = storage.remaining * BYTES_PER_MB;
  }
  // The duplicate record sets the org's rules made since the checkpoint of
  // the records the rewind deletes: named beside what Salesforce wrote about
  // them, and kept for the rewind, which takes no other.
  await nameDuplicateSets(org, diff, previewDirOf(request.folder, previewId), checkpoint.takenAt);

  // Of a rewind limited to some objects, what it writes, as its own plan says.
  const picked = request.objects !== undefined ? new Set(request.objects) : undefined;
  const selected = diffOfPicked(diff, picked);
  const written = objectsWrittenBy(selected);
  // Of a rewind of every object not asked to delete the records outside the
  // checkpoint, what it writes too: it keeps the records they hang from.
  // Counted on the diff, the emails of an order it kept were said, its Draft
  // update among them, live.
  const outsideHangs =
    picked === undefined &&
    checkpoint.scope.mode === 'picked' &&
    diff.objects.some((object) => object.outside.length > 0);
  const keepsOutside = outsideHangs && request.acceptOutside === false;
  let plan: RewindSelectionPlan | undefined;
  if (picked !== undefined || keepsOutside) {
    plan = await planSelection({
      checkpoint,
      previewDir: previewDirOf(request.folder, previewId),
      readAt,
      ...(picked !== undefined ? { objects: picked } : {}),
      acceptOutside: request.acceptOutside === true,
      heldRows: snapshotRowsOf(checkpoint, request.folder),
      ...(signal ? { signal } : {}),
    });
    for (const { objectApiName } of plan.acts) {
      if (!written.includes(objectApiName)) written.push(objectApiName);
    }
  }
  let automation: ForgeTargetAutomation | undefined;
  if (written.length > 0 && deps.readAutomation) {
    try {
      automation = await deps.readAutomation(written);
    } catch (err: unknown) {
      automation = automationUnread(written, extractErrorMessage(err));
    }
  }
  // Whether the org delivers the emails of what fires as the rewind writes,
  // read only once something that runs may send one, on the writes the
  // command line's and a pipeline's bounds judge it on: the page asks for
  // them to be accepted, and the rewind reads it again before it writes.
  let deliverability: RunDeliverability | undefined;
  let deliverabilityRequests = 0;
  let asksEmails = false;
  const acted = plan ? selectionDiff(diff, plan) : selected;
  const steps = rewindStepsOf(acted);
  const muted =
    automation && request.muteAutomation === true
      ? planMute(automation, removalStepsWrites(steps))
      : undefined;
  // A dry run that planned the mute from the read alone passed a user who
  // may not assign permission sets, whom the rewind then refused.
  const asked =
    automation && muted && muted.plan.assign.length > 0 && deps.mute
      ? await muteOfSteps(deps.mute, automation, steps)
      : undefined;
  const muteRefusal = asked && 'refusal' in asked ? asked.refusal : undefined;
  // What the lease of that mute sends from its take to its release: the plan
  // asked of the org counts too the leases other runs left past their end,
  // which its take releases first; one planned from the read alone, its own.
  const muteRequests = muteLeaseRequests(
    asked === undefined
      ? muted?.plan
      : 'refusal' in asked
        ? asked.plan
        : (asked.mute?.plan ?? muted?.plan),
  );
  if (automation) {
    const emails = await actDeliverability({
      act: 'rewind',
      orgName,
      automation,
      steps,
      ...(muted ? { plan: muted.plan } : {}),
      accepted: false,
      mayMute: muted === undefined,
      read: () => readEmailDeliverability(org),
    });
    deliverability = emails.gate.deliverability;
    asksEmails = emails.refusal !== undefined;
    deliverabilityRequests = emails.ofRun.read?.requests ?? 0;
  }

  const read = kept.global();
  const worked = read
    ? new Set((await workedObjects({ describeGlobal: () => read })).keys())
    : undefined;
  const inCheckpoint = new Set(
    checkpoint.objects.map(({ objectApiName }) => objectApiName.toLowerCase()),
  );
  // A checkpoint that holds files holds their links and versions with them:
  // no relationship to either leads outside it, as the diff reads them.
  if (checkpoint.files !== undefined) {
    for (const held of [FILE_LINK_OBJECT, FILE_VERSION_OBJECT])
      inCheckpoint.add(held.toLowerCase());
  }
  const relationships = new Map<string, ObjectRelationships>();
  for (const [objectApiName, body] of kept.bodies) {
    relationships.set(
      objectApiName,
      relationshipsOf(body, { inCheckpoint, ...(worked ? { worked } : {}) }),
    );
  }
  // Of a rewind limited to some objects, what goes with a parent is what goes
  // with a parent it deletes, as its own plan says: the diff counts what goes
  // with any, and a rewind of contacts alone, their accounts left, was
  // estimated 25 requests and sent 89. So it is of a rewind that keeps what
  // records outside hang from: the contacts of an account it kept no longer
  // went with it, each deleted on its own and read for what hangs from it,
  // and a rewind estimated 91 requests sent 113, live.
  // What it writes to the objects not picked is its plan's too: what goes
  // with a record it deletes, an order among it set back to Draft first; what
  // it sends on its own, which Undo couldn't bring back; what comes back with
  // a parent it brings back, deleted again. Left out, a rewind of an account
  // and a price book that sent their opportunity on its own was estimated 86
  // requests and sent 101, live.
  const unpicked = plan !== undefined ? unpickedActsOf(diff, plan) : [];
  const priced =
    plan !== undefined
      ? {
          ...selected,
          objects: [...selected.objects, ...unpicked],
          withParentDeleted: plan.acts.flatMap(({ objectApiName, withParent }) =>
            (withParent ?? 0) > 0 ? [{ objectApiName, count: withParent ?? 0 }] : [],
          ),
          undoCannot: plan.undoCannot,
        }
      : selected;
  // Of the objects it sends more than one read of records of on their own,
  // the relationships something in the org points through, asked as its
  // removal asks them first, and kept for the rewind's gate
  // (`dependentsPointing.ts`).
  const along = new Map(
    (priced.withParentDeleted ?? []).map(({ objectApiName, count }) => [objectApiName, count]),
  );
  // What its plan keeps is not sent either.
  const keptBack = new Map(
    (plan !== undefined ? keptOfSelection(plan) : []).map(({ objectApiName, count }) => [
      objectApiName,
      count,
    ]),
  );
  const pointing = new Map<string, number>();
  for (const object of priced.objects) {
    const alone =
      object.toDelete.createdSince +
      object.toDelete.broughtBackSince -
      (along.get(object.objectApiName) ?? 0) -
      (keptBack.get(object.objectApiName) ?? 0);
    const body = kept.bodies.get(object.objectApiName);
    const held = relationships.get(object.objectApiName);
    if (alone <= ASKED_FIRST_PAST || body === undefined || held === undefined) continue;
    const workedNow =
      worked ?? new Set((await workedObjects({ describeGlobal: kept.describeGlobal })).keys());
    const count = await pointingCount(
      kept.reader,
      dependentRelationshipsOf(body, workedNow),
      signal,
    );
    pointing.set(object.objectApiName, count);
    relationships.set(object.objectApiName, { ...held, pointing: count });
  }
  await keepPointing(previewDirOf(request.folder, previewId), pointing);
  const cost = rewindEstimate({
    objects: checkpoint.objects,
    diff: priced,
    ...(picked !== undefined ? { readDiff: diff, picked } : {}),
    automationRequests: automation?.requests ?? 0,
    ...(deliverabilityRequests > 0 ? { deliverabilityRequests } : {}),
    ...(muteRequests > 0 ? { muteRequests } : {}),
    ...(setsNamed(selected) > 0 ? { duplicateSets: setsNamed(selected) } : {}),
    relationships,
    ...(request.reusesPreview === true ? { reusesPreview: true } : {}),
    ...(plan !== undefined ? { kept: keptOfSelection(plan) } : {}),
    own: rewindWriters(checkpoint.takenBy, userId ?? ''),
  });
  const estimate: CheckpointEstimate = { ...cost, apiRequestsLeft: budget.remaining };
  const records = writtenByDiff(acted.objects, acted.withParentDeleted, deletedOutsideOf(acted));
  // What still runs: a rewind that mutes sends nothing of what its bypasses
  // keep quiet, which neither counts against the day's emails nor refuses it.
  const running = muted?.automation ?? automation;
  const emails = running ? checkpointEmails(records, running, budget.emails) : [];
  const emailsUncounted = running ? checkpointEmailsUncounted(records, running) : undefined;
  // Not told whether the rewind may delete what outside hangs from what it
  // deletes, the page asks for both rewinds: their emails differ by what the
  // one that keeps it does not write, planned on this machine from the reads
  // made, the org not read again. Counted for the rewind that deletes it
  // alone, the page said the emails of an account its rewind kept.
  const keepingOutside =
    outsideHangs && request.acceptOutside === undefined && running
      ? selectionDiff(
          diff,
          await planSelection({
            checkpoint,
            previewDir: previewDirOf(request.folder, previewId),
            readAt,
            acceptOutside: false,
            heldRows: snapshotRowsOf(checkpoint, request.folder),
            ...(signal ? { signal } : {}),
          }),
        )
      : undefined;
  const emailsKeepingOutside =
    keepingOutside && running
      ? checkpointEmails(
          writtenByDiff(
            keepingOutside.objects,
            keepingOutside.withParentDeleted,
            deletedOutsideOf(keepingOutside),
          ),
          running,
          budget.emails,
        )
      : undefined;

  const answered = await accepted.ofPreview({
    checkpoint,
    previewDir: previewDirOf(request.folder, previewId),
    diff,
    readAt,
    // Not told, the page asks for both rewinds: one that deletes more is asked about more.
    acceptOutside: request.acceptOutside !== false,
    ...(picked !== undefined ? { objects: picked } : {}),
    heldRows: snapshotRowsOf(checkpoint, request.folder),
    ...(automation
      ? {
          runs: {
            automation: running ?? automation,
            steps,
            ...(emailsUncounted !== undefined ? { uncounted: emailsUncounted } : {}),
            asksEmails,
          },
        }
      : {}),
    ...(signal ? { signal } : {}),
  });
  if (answered.length > 0) diff.acceptedBefore = answered;

  const holder = deps.store.heldBy(checkpoint.org.organizationId);
  const writing = holder === undefined ? await deps.runWriting?.(guard.org.id) : undefined;
  const [remaking] = await remakingUnderway({
    store: deps.store,
    organizationId: checkpoint.org.organizationId,
    orgName,
    org,
    readAt,
    nothingDone: NOTHING_WRITTEN,
    takes: { checkpoint, ...(picked ? { objects: picked } : {}), bodies: kept.bodies },
    ...(deps.now ? { now: deps.now } : {}),
  });
  // An erasure since comes last: what nothing lifts is said first, and the
  // page's box beside the erasure lifts the one left.
  const refusal =
    holder !== undefined
      ? previewLockedRefusal(orgName, holder)
      : writing !== undefined
        ? ({ code: 'RUN_WRITING', message: writing } satisfies CheckpointRefusal)
        : (remaking ??
          muteRefusal ??
          budgetRefusal(
            'rewind',
            {
              run: cost.apiRequests - deliverabilityRequests - muteRequests,
              deliverability: deliverabilityRequests,
              mute: muteRequests,
            },
            budget,
            orgName,
          ) ??
          emailsRefusal('rewind', emails, orgName) ??
          (selected.files !== undefined
            ? fileStorageRefusal(
                'rewind',
                { files: filesBroughtBack(selected), bytes: selected.files.storage.bringBack },
                storage?.remaining,
                orgName,
              )
            : undefined) ??
          (changed.erasedSince !== undefined && request.acceptErased !== true
            ? erasedSinceRefusal(orgName, changed.erasedSince, NOTHING_WRITTEN)
            : undefined));
  return {
    previewed: true,
    diff,
    ...(automation ? { automation } : {}),
    ...(emails.length > 0 ? { emails } : {}),
    ...(emailsKeepingOutside ? { emailsKeepingOutside } : {}),
    ...(emailsUncounted !== undefined ? { emailsUncounted } : {}),
    ...(deliverability ? { deliverability } : {}),
    estimate,
    ...(refusal ? { refusal } : {}),
  };
}

/** The reasons a plan keeps a record it would delete, for what hangs from it. */
const KEPT_TO_DELETE: ReadonlySet<string> = new Set([
  'outsideNotAccepted',
  'holdsLeft',
  'contactKept',
]);

/**
 * Per object, the records to delete the plan of a selection keeps for what
 * hangs from them, and those they hang from: the read after its pass finds
 * them still to delete (`RewindEstimateInput.kept`).
 */
function keptOfSelection(
  plan: Pick<RewindSelectionPlan, 'left'>,
): Array<{ objectApiName: string; count: number }> {
  const kept = new Map<string, number>();
  for (const { objectApiName, reason, count } of plan.left) {
    if (KEPT_TO_DELETE.has(reason)) kept.set(objectApiName, (kept.get(objectApiName) ?? 0) + count);
  }
  return [...kept].map(([objectApiName, count]) => ({ objectApiName, count }));
}
