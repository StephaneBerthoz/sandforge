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
 */

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { inEnglish, type Say } from '../../core/common/say.js';
import type { OperationOutcome } from '../sync/DataSync.js';
import { DeletionsCarried, type DeletionsCarriedDeps } from '../sync/deletionsCarried.js';
import { DeletionsGone } from '../sync/deletionTies.js';
import { targetWriteFieldsOf } from '../sync/targetWriteFields.js';
import type { OrgReader, TargetWrite } from './RealtimeApplier.js';
import { SESSION_TEXTS } from './sessionTexts.js';

/** Most records an sObject Collections call takes. */
const RECORDS_PER_CALL = 200;

/** What a session's file is told of its deletions (`SessionRun.deletions`). */
export type DeletionsRecord = Required<
  Pick<DeletionsCarriedDeps, 'stamps' | 'creations' | 'onDeleted'>
>;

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
  /** Told what the session's deletions leave its removal unable to undo, each time in full. */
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
}

/** See the module's comment. */
export class SessionDeletions {
  private readonly gone = new DeletionsGone();
  private relationsFirst = 0;
  /** Per object, how many never come back. */
  private readonly lost = new Map<string, number>();

  constructor(private readonly deps: SessionDeletionsDeps) {}

  /** Delete `wanted`, the ids of each object, what takes others along first. */
  async send(wanted: ReadonlyMap<string, readonly string[]>): Promise<DeletionsSent> {
    const { target, write, record, objects = [] } = this.deps;
    const any = [...wanted.values()].some((ids) => ids.length > 0);
    const deletedFrom = [...new Set([...wanted.keys(), ...objects])];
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
        ),
      ...(record ? { creations: record.creations } : {}),
      onDeleted: record?.onDeleted ?? (() => undefined),
      gone: this.gone,
    });
    let failure: string | undefined;
    try {
      // Details first: one whose parent the target will not say goes at once.
      for (const [name, ids] of any ? [...wanted].reverse() : []) {
        await carried.take(name, [...new Set(ids)]);
      }
      if (any) await carried.send();
    } catch (err: unknown) {
      failure = extractErrorMessage(err);
    }
    this.note(carried, deletedFrom);
    const failures = new Map(
      [...wanted].flatMap(([name, ids]) => {
        const said = carried.answered(name).failure ?? failure;
        return said === undefined ? [] : ids.map((id) => [id, said] as const);
      }),
    );
    return {
      any,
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
    this.relationsFirst += carried.relationsFirst;
    for (const name of objects) {
      const { notComingBack } = carried.answered(name);
      if (notComingBack > 0) this.lost.set(name, (this.lost.get(name) ?? 0) + notComingBack);
    }
    if (this.relationsFirst === 0 && this.lost.size === 0) return;
    const { note, say = inEnglish } = this.deps;
    const first = this.relationsFirst;
    const {
      relationDeletedFirst: oneFirst,
      relationsDeletedFirst: someFirst,
      notComingBackOne: oneLost,
      notComingBack: someLost,
    } = SESSION_TEXTS;
    note?.([
      ...(first > 0 ? [say(first === 1 ? oneFirst : someFirst, { count: first })] : []),
      ...[...this.lost].map(([object, count]) =>
        say(count === 1 ? oneLost : someLost, { object, count }),
      ),
    ]);
  }
}
