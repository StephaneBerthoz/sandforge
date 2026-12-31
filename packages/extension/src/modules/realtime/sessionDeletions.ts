/**
 * The deletions of a Real-Time session in its target, sent as a delta run
 * sends its own (`DeletionsCarried`): a record goes with the one it hangs from,
 * and one the target refuses for what is under it goes again once that is gone.
 *
 * Sent object by object, the account before its contacts and its won
 * opportunity, the account was refused for the opportunity, which then went
 * alone, and nothing sent the account again: it stayed in the target.
 *
 * What went before is remembered for as long as the session lasts: a contact
 * deleted an hour before its account comes back no more once the account goes.
 *
 * What the target deletes along with them, whoever made it, is read before
 * each goes, said with the session's notes and named in its file
 * (`sessionAlong.ts`).
 */

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { inEnglish, type Say } from '../../core/common/say.js';
import type { OperationOutcome } from '../sync/DataSync.js';
import { ACCOUNT_CONTACT_RELATION } from '../../core/common/platformRecords.js';
import {
  DeletionsCarried,
  type DeletionsCarriedDeps,
  type RelationsLost,
} from '../sync/deletionsCarried.js';
import { DeletionsGone } from '../sync/deletionTies.js';
import type { SyncCreationRecorder } from '../sync/SyncRunCreations.js';
import { targetWriteFieldsOf } from '../sync/targetWriteFields.js';
import { LateDeletions, type LateDeletionsDeps } from './lateDeletions.js';
import type { OrgReader, OwnWriteLedger, TargetWrite } from './RealtimeApplier.js';
import { SessionAlong, type HeldAlong } from './sessionAlong.js';
import { SESSION_TEXTS } from './sessionTexts.js';

/** Most records an sObject Collections call takes. */
const RECORDS_PER_CALL = 200;

/** What a session's file is told of its deletions (`SessionRun.deletions`). */
export type DeletionsRecord = Required<
  Pick<DeletionsCarriedDeps, 'stamps' | 'creations' | 'onDeleted'>
> &
  Pick<DeletionsCarriedDeps, 'keepRelations'> & {
    /** Told what the target deleted along with some of them (`SyncCreationRecorder.wentAlong`). */
    wentAlong?: SyncCreationRecorder['wentAlong'];
  };

/** What the deletions are sent with. */
export interface SessionDeletionsDeps {
  target: OrgReader;
  write: TargetWrite;
  /** Absent for a session that keeps nothing of what it writes. */
  record?: DeletionsRecord;
  /**
   * The objects the session deletes from: the lookups between them tell what a
   * record deleted later leaves in the recycle bin for good. Absent, those of
   * each send alone.
   */
  objects?: readonly string[];
  /** The user the session writes as, and its own writes: no change of theirs is someone's edit ({@link LateDeletions}). */
  user?: LateDeletionsDeps['user'];
  ownWrites?: Pick<OwnWriteLedger, 'editedAt'>;
  /**
   * Told what went along with the session's deletions, and what they leave its
   * removal unable to undo, each time in full.
   */
  note?: (notes: readonly string[]) => void;
  /** Says those notes in the editor's language; English unless given. */
  say?: Say;
}

/** What became of the deletions sent. */
export interface DeletionsSent {
  /** Whether any was. */
  any: boolean;
  /** What the target answered of a record, no error when nothing: one that went with another is deleted. */
  answerOf: (id: string) => OperationOutcome;
  /** When someone edited a record since it was read, its deletion then not sent; undefined when nobody did. */
  editedAt: (id: string) => number | undefined;
}

/** See the module's comment. */
export class SessionDeletions {
  private readonly gone = new DeletionsGone();
  /** The relations of contacts to other accounts gone for good. */
  private readonly relations: RelationsLost = { madeAgain: 0, unkept: 0 };
  /** Why some could not be read before they went. */
  private relationsUnread: string | undefined;
  /** Per object, how many never come back. */
  private readonly lost = new Map<string, { count: number; onlyWithAnother: boolean }>();

  private readonly along: SessionAlong;

  constructor(private readonly deps: SessionDeletionsDeps) {
    this.along = new SessionAlong(deps.target);
  }

  /** What the target would delete along with records held for a decision: see {@link HeldAlong}. */
  wouldTake(objectApiName: string, ids: readonly string[]): Promise<Map<string, HeldAlong>> {
    return this.along.withEach(objectApiName, ids);
  }

  /**
   * Delete `wanted`, the ids of each object, what takes others along first.
   *
   * @param readAt - When each record to leave in the target if someone edits
   *   it before its delete goes had last been edited, as the session read it.
   */
  async send(
    wanted: ReadonlyMap<string, readonly string[]>,
    readAt: ReadonlyMap<string, number> = new Map(),
  ): Promise<DeletionsSent> {
    const { target, write, record, objects = [], user, ownWrites, say = inEnglish } = this.deps;
    const late = new LateDeletions({
      query: (soql) => target.query(soql),
      readAt,
      wanted,
      describe: (name) => target.describe(name),
      ...(user ? { user } : {}),
      ...(ownWrites ? { editedByAnother: (id, at) => ownWrites.editedAt(id, at) } : {}),
      say,
    });
    const any = [...wanted.values()].some((ids) => ids.length > 0);
    const deletedFrom = [...new Set([...wanted.keys(), ...objects])];
    const along = this.along.before();
    const carried = new DeletionsCarried({
      objects: deletedFrom,
      describe: async (name) => targetWriteFieldsOf({ name, ...(await target.describe(name)) }),
      query: (soql) => target.query(soql),
      stamps: record?.stamps ?? (async () => []),
      write: (objectApiName, ids) =>
        write(
          {
            objectApiName,
            operation: 'delete',
            externalIdField: 'Id',
            fieldMappings: [],
            transformRules: [],
            excludedFields: [],
            addOnFields: [],
            batchSize: RECORDS_PER_CALL,
            insertOrder: 0,
          },
          ids.map((Id) => ({ Id })),
          undefined,
          undefined,
          // Around each of its calls, so that the dates are read right before it.
          readAt.size > 0 ? late.over : undefined,
        ),
      ...(record ? { creations: record.creations } : {}),
      ...(record?.keepRelations ? { keepRelations: record.keepRelations } : {}),
      onDeleted: (name, ids, held) => {
        record?.onDeleted(name, ids, held);
        if (!record?.wentAlong) return;
        for (const went of along.wentWith(ids)) record.wentAlong(went.objectApiName, went.rows);
      },
      gone: this.gone,
    });
    let failure: string | undefined;
    try {
      const details = any ? [...wanted].reverse() : [];
      // Before any goes: what went cannot be read.
      for (const [name, ids] of details) await along.under(name, [...new Set(ids)]);
      // Details first: one whose parent the target will not say goes at once.
      for (const [name, ids] of details) await carried.take(name, [...new Set(ids)]);
      if (any) await carried.send();
    } catch (err: unknown) {
      failure = extractErrorMessage(err);
    }
    this.along.add(along, wanted, (id) => carried.answerOf(id)?.success === true);
    this.note(carried, deletedFrom);
    const failures = new Map(
      [...wanted].flatMap(([name, ids]) => {
        const said = carried.answered(name).failure ?? failure;
        return said === undefined ? [] : ids.map((id) => [id, said] as const);
      }),
    );
    return {
      any,
      editedAt: (id) => late.editedAt(id),
      answerOf: (id) => {
        const failed = failures.get(id);
        return (
          carried.answerOf(id) ?? { success: false, errors: failed === undefined ? [] : [failed] }
        );
      },
    };
  }

  /** Add what a send left behind it to what the session said of the ones before. */
  private note(carried: DeletionsCarried, objects: readonly string[]): void {
    const { madeAgain, unkept } = carried.relationsLost;
    this.relations.madeAgain += madeAgain;
    this.relations.unkept += unkept;
    this.relationsUnread ??= carried.relationsUnread;
    for (const name of objects) {
      const { notComingBack, onlyWithAnother = false } = carried.answered(name);
      if (notComingBack === 0 || name === ACCOUNT_CONTACT_RELATION) continue;
      const { count } = this.lost.get(name) ?? { count: 0 };
      this.lost.set(name, { count: count + notComingBack, onlyWithAnother });
    }
    const { note, say = inEnglish } = this.deps;
    const texts = SESSION_TEXTS;
    const counted = (count: number, one: string, some: string, object = ''): string[] =>
      count > 0 ? [say(count === 1 ? one : some, { object, count })] : [];
    const said = [
      // Before what is gone for good, some of which went along.
      ...this.along.notes(say),
      ...counted(this.relations.madeAgain, texts.relationMadeAgain, texts.relationsMadeAgain),
      ...counted(this.relations.unkept, texts.relationUnkept, texts.relationsUnkept),
      ...(this.relationsUnread === undefined
        ? []
        : [say(texts.relationsUnread, { reason: this.relationsUnread })]),
      ...[...this.lost].flatMap(([object, { count, onlyWithAnother }]) =>
        onlyWithAnother
          ? counted(count, texts.restoredOnlyWithAnotherOne, texts.restoredOnlyWithAnother, object)
          : counted(count, texts.notComingBackOne, texts.notComingBack, object),
      ),
    ];
    if (said.length > 0) note?.(said);
  }
}
