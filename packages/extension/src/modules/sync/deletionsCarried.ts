/**
 * The deletions a run carries in its target, in the order that leaves the
 * recycle bin the most to give back.
 *
 * Salesforce brings back a record deleted with the one it hangs from as that
 * one comes back, and never one deleted before a record it hangs from or
 * names, once that one is deleted too (`deletionTies.ts`). A run whose source
 * had deleted a contact and its account sent the contact, then the account,
 * and its removal brought the account back without the contact.
 *
 * So the objects go in the order of an emptying (`sendingOrder`): a record
 * goes with the one it hangs from, named in the run's file before the call
 * that takes it, and goes before one it would keep from being deleted. A
 * record the org refuses is sent again once something that kept it went: a
 * relation of its contacts, then the records under it known to make the org
 * refuse it, on their own, and only once it is refused still, all the others.
 * What a removal of the run cannot bring back for it is said, and noted in the
 * run's file, as the deletes are answered.
 */

import { ACCOUNT, ACCOUNT_CONTACT_RELATION } from '../../core/common/platformRecords.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { limitSplitting } from '../../core/common/governorLimit.js';
import { MAY_HAVE_BEEN_WRITTEN } from '../../core/engine/brokenCall.js';
import { freeAccounts } from '../../core/removal/contactRelations.js';
import type { OperationOutcome } from './DataSync.js';
import {
  DeletionsGone,
  idKey,
  relationsAmong,
  rootsOf,
  sendingOrder,
  tiesOf,
  untied,
  type DeletionRelations,
  type RecordTies,
} from './deletionTies.js';
import { RUN_NOTES } from './runNotes.js';
import type { HeldStamp, SyncCreationRecorder } from './SyncRunCreations.js';
import type { TargetWriteFields } from './targetWriteFields.js';
import { WriteCancelledError } from './WriteCancelledError.js';

/** What the deletions are carried with. */
export interface DeletionsCarriedDeps {
  /** The objects to delete from, the last written first: what decides where no lookup does. */
  objects: readonly string[];
  describe?: (
    objectApiName: string,
  ) => Promise<Pick<TargetWriteFields, 'deletedWith' | 'heldBy' | 'fields'>>;
  query?: (soql: string) => Promise<readonly unknown[]>;
  /** Who had last modified each record, and when, read before it is deleted. */
  stamps: (objectApiName: string, ids: readonly string[]) => Promise<readonly HeldStamp[]>;
  /**
   * Send the records to be deleted: an outcome each, in their order.
   *
   * @throws WriteCancelledError - Stopped, with the outcomes of those sent.
   */
  write: (
    objectApiName: string,
    ids: readonly string[],
  ) => Promise<{ outcomes: OperationOutcome[]; notes: string[] }>;
  /** Waited for before each call. */
  whilePaused?: () => Promise<void>;
  /** The run's file, which names a record before the call that takes it. */
  creations?: Pick<
    SyncCreationRecorder,
    'toDelete' | 'deleting' | 'deleteAnswered' | 'notComingBack'
  >;
  /** Told of the records deleted, sent or gone with the one they hang from. */
  onDeleted: (objectApiName: string, ids: readonly string[], held: readonly HeldStamp[]) => void;
  signal?: AbortSignal;
  /** What went before, for deletions carried in several times: none unless given. */
  gone?: DeletionsGone;
}

/** What became of the deletions of an object. */
export interface DeletionsAnswered {
  /** An outcome a record the org answered of, or that went with another. */
  outcomes: OperationOutcome[];
  notes: string[];
  /** Whether some are left without an answer: not reached, or sent by a call that failed. */
  unanswered: boolean;
  /** Why a call failed, some of it maybe done; absent when none did. */
  failure?: string;
  /** Of those deleted, how many the removal of the run cannot bring back. */
  notComingBack: number;
}

/** See the module's comment. */
export class DeletionsCarried {
  /** Per object, the records its turn came with. */
  private readonly ofObject = new Map<string, readonly string[]>();
  /** The records to delete the org did not answer of, by key. */
  private readonly left = new Map<string, RecordTies>();
  /** Those it refused, by key, each with how many deletes had gone by then. */
  private readonly stays = new Map<string, { record: RecordTies; at: number }>();
  /** The deletes that went, and what they leave the recycle bin to give back. */
  private readonly gone: DeletionsGone;
  /** What never comes back. */
  private readonly lost: RecordTies[] = [];
  /** What the org answered of each record sent, by key; the one a record went with answered for it. */
  private readonly answers = new Map<string, OperationOutcome>();
  private readonly held = new Map<string, HeldStamp>();
  private readonly notes = new Map<string, string[]>();
  private readonly failures = new Map<string, string>();
  private among: Promise<DeletionRelations> | undefined;
  private relationsBefore = 0;

  constructor(private readonly deps: DeletionsCarriedDeps) {
    this.gone = deps.gone ?? new DeletionsGone();
  }

  /** Per object, the records still to go, by key: they hold nothing back. */
  along(): ReadonlyMap<string, ReadonlySet<string>> {
    const along = new Map<string, Set<string>>();
    for (const [key, { objectApiName }] of this.left) {
      const keys = along.get(objectApiName);
      if (keys) keys.add(key);
      else along.set(objectApiName, new Set([key]));
    }
    return along;
  }

  /** Whether a record is deleted, or still to go. */
  goes(id: string): boolean {
    return this.left.has(idKey(id)) || this.answers.get(idKey(id))?.success === true;
  }

  /** What the org answered of a record; the one it went with answered for it. */
  answerOf(id: string): OperationOutcome | undefined {
    return this.answers.get(idKey(id));
  }

  /** How many relations of contacts to other accounts were deleted before the accounts. */
  get relationsFirst(): number {
    return this.relationsBefore;
  }

  /**
   * Take in `ids`, the records of an object to delete. Those the target would
   * not say the ties of go at once, on their own: refused, they keep in the
   * target the one they hang from, which its own turn then finds.
   *
   * @throws WriteCancelledError - Stopped: what was done is in {@link answered}.
   */
  async take(objectApiName: string, ids: readonly string[]): Promise<void> {
    this.ofObject.set(objectApiName, ids);
    if (ids.length === 0) return;
    const { stamps, query, signal } = this.deps;
    for (const stamp of await stamps(objectApiName, ids)) this.held.set(idKey(stamp.id), stamp);
    const { records, unread } = await tiesOf(
      objectApiName,
      ids,
      await this.relations(),
      query,
      signal,
    );
    for (const record of records) {
      this.left.set(idKey(record.id), record);
      this.gone.tie(record);
    }
    if (!unread) return;
    this.say(objectApiName, RUN_NOTES.hangingFromUnread(objectApiName, unread.why));
    await this.go(objectApiName, unread.ids);
  }

  /**
   * Delete every record taken in.
   *
   * @throws WriteCancelledError - Stopped: what was done is in {@link answered}.
   */
  async send(): Promise<void> {
    const order = sendingOrder(this.deps.objects, (await this.relations()).relations);
    for (const objectApiName of order) {
      for (;;) {
        const ids = rootsOf(objectApiName, this.left).map(({ id }) => id);
        if (ids.length === 0) break;
        await this.go(objectApiName, ids);
      }
    }
    // Those that hang from one another in a ring.
    for (const objectApiName of order) {
      await this.go(objectApiName, this.of(objectApiName, this.left.values()));
    }
    for (;;) {
      const freed = [...this.stays.values()].flatMap(({ record, at }) =>
        this.gone.freedSince(record.id, at) ? [record] : [],
      );
      if (freed.length === 0) return;
      for (const objectApiName of order)
        await this.call(objectApiName, this.of(objectApiName, freed));
    }
  }

  /** What became of the records an object's turn came with. */
  answered(objectApiName: string): DeletionsAnswered {
    const ids = this.ofObject.get(objectApiName) ?? [];
    const outcomes = ids.flatMap((id) => {
      const answer = this.answers.get(idKey(id));
      return answer ? [answer] : [];
    });
    const failure = this.failures.get(objectApiName);
    const notComingBack = this.lost.filter(
      (record) => record.objectApiName === objectApiName,
    ).length;
    return {
      outcomes,
      notes: [
        ...(this.notes.get(objectApiName) ?? []),
        ...(notComingBack > 0 ? [RUN_NOTES.notComingBack(notComingBack, objectApiName)] : []),
      ],
      unanswered: outcomes.length < ids.length,
      ...(failure !== undefined ? { failure } : {}),
      notComingBack,
    };
  }

  /** The lookups between the objects deleted from, read once. */
  private relations(): Promise<DeletionRelations> {
    this.among ??= relationsAmong(this.deps.objects, this.deps.describe);
    return this.among;
  }

  /** The ids of an object's records among `records`. */
  private of(objectApiName: string, records: Iterable<RecordTies>): string[] {
    return [...records]
      .filter((record) => record.objectApiName === objectApiName)
      .map(({ id }) => id);
  }

  /**
   * Send records, and once more those the org refused that hold others, as far
   * as something that kept them goes without all that hangs from them: the
   * relations of an account's contacts, then what the org is known to refuse
   * it for (`REFUSING_CASCADES`), an opportunity closed won.
   */
  private async go(objectApiName: string, ids: readonly string[]): Promise<void> {
    await this.call(objectApiName, ids);
    const refused = (): string[] =>
      ids.filter((id) => this.stays.has(idKey(id)) && this.under([id]).length > 0);
    if (objectApiName === ACCOUNT && refused().length > 0) {
      await this.call(objectApiName, await this.freedOfRelations(refused()));
    }
    const holding = this.under(refused()).filter(({ mayRefuse }) => mayRefuse);
    if (holding.length === 0) return;
    for (const name of new Set(holding.map((record) => record.objectApiName))) {
      await this.go(name, this.of(name, holding));
    }
    await this.call(
      objectApiName,
      refused().filter((id) => {
        const { at } = this.stays.get(idKey(id)) ?? { at: this.gone.now };
        return this.gone.freedSince(id, at);
      }),
    );
  }

  /**
   * The accounts of `refused` the org refused for a relation of one of their
   * contacts to another account, those relations deleted: it asks for it
   * before it deletes an account, and a contact would otherwise go before its
   * account, and never come back.
   */
  private async freedOfRelations(refused: readonly string[]): Promise<string[]> {
    const { query, signal } = this.deps;
    if (!query) return [];
    let cancelled: WriteCancelledError | undefined;
    const gone: string[] = [];
    const { freed } = await freeAccounts(
      {
        query: async (soql) => {
          const records = (await query(soql)) as Array<Record<string, unknown>>;
          return { records, totalSize: records.length, done: true };
        },
        destroy: async (objectApiName, ids) => {
          try {
            const { outcomes } = await this.deps.write(objectApiName, ids);
            return outcomes.map(({ success, errors }, at) => ({
              id: ids[at],
              success,
              errors: errors.map((message) => ({ message })),
            }));
          } catch (err: unknown) {
            if (err instanceof WriteCancelledError) cancelled = err;
            throw err;
          }
        },
      },
      new Map(
        refused.map((id) => [id, (this.answers.get(idKey(id))?.errors ?? []).join('; ')] as const),
      ),
      {
        stopped: () => signal?.aborted === true || cancelled !== undefined,
        splitting: limitSplitting(),
        onDeleted: (relations) => gone.push(...relations.map(({ id }) => id)),
        say: (reason) => this.say(ACCOUNT, reason),
      },
    );
    if (gone.length > 0) {
      this.relationsBefore += gone.length;
      this.say(ACCOUNT, RUN_NOTES.relationsDeletedFirst(gone.length));
      // One the source had deleted too was to go with its contact: it is done.
      const own = gone.filter((id) => this.left.has(idKey(id)));
      this.wentWith(ACCOUNT_CONTACT_RELATION, own);
      for (const id of own) this.lose(this.gone.went(id));
    }
    if (cancelled) throw cancelled;
    if (signal?.aborted) throw new WriteCancelledError(ACCOUNT, []);
    return freed;
  }

  /** The records still to go that hang from one of `ids`, or from one that does. */
  private under(ids: readonly string[]): RecordTies[] {
    return this.gone.under(ids, this.left);
  }

  /** Send `ids`, and settle what the org answered, of them and of what goes with them. */
  private async call(objectApiName: string, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const { creations, whilePaused, signal } = this.deps;
    await whilePaused?.();
    if (signal?.aborted) throw new WriteCancelledError(objectApiName, []);
    const sent = ids.map(
      (id) =>
        this.left.get(idKey(id)) ?? this.stays.get(idKey(id))?.record ?? untied(objectApiName, id),
    );
    // In the run's file before the call that takes them, each object under its name.
    const taken = byObject(this.under(ids));
    for (const [name, below] of taken) {
      creations?.toDelete?.(name, below, this.heldOf(below));
      try {
        await creations?.deleting?.(name, below);
      } catch {
        // The file takes no line any more: the call below is refused its own, and none goes.
      }
    }
    creations?.toDelete?.(objectApiName, ids, this.heldOf(ids));
    for (const id of ids) {
      this.left.delete(idKey(id));
      this.stays.delete(idKey(id));
    }
    try {
      const { outcomes, notes } = await this.deps.write(objectApiName, ids);
      this.settle(objectApiName, sent, outcomes, taken);
      this.say(objectApiName, ...notes);
    } catch (err: unknown) {
      if (err instanceof WriteCancelledError) {
        this.settle(objectApiName, sent, err.written, taken);
        this.say(objectApiName, ...err.notes);
        throw err;
      }
      // Some of it may be done: what was to go with them may be gone, and stays named.
      this.failures.set(objectApiName, extractErrorMessage(err));
      for (const [name, below] of taken) this.unknown(name, below, objectApiName);
    }
  }

  /** Keep what the org answered of `sent`, in that order, and what went with those it deleted. */
  private settle(
    objectApiName: string,
    sent: readonly RecordTies[],
    outcomes: readonly OperationOutcome[],
    taken: ReadonlyMap<string, readonly string[]>,
  ): void {
    const deleted: string[] = [];
    const unanswered: string[] = [];
    const along: RecordTies[] = [];
    const lost: RecordTies[] = [];
    sent.forEach((record, at) => {
      const outcome = outcomes[at];
      if (outcome === undefined) return;
      const key = idKey(record.id);
      this.answers.set(key, outcome);
      if (outcome.success) {
        const below = this.under([record.id]);
        for (const each of below) this.left.delete(idKey(each.id));
        deleted.push(record.id);
        along.push(...below);
        lost.push(...this.gone.went(record.id, below));
      } else if (outcome.errors.some((error) => error.includes(MAY_HAVE_BEEN_WRITTEN))) {
        unanswered.push(record.id);
      } else {
        this.stays.set(key, { record, at: this.gone.now });
      }
    });
    this.deps.onDeleted(objectApiName, deleted, this.heldOf(deleted));
    for (const [name, below] of byObject(along)) this.wentWith(name, below);
    this.lose(lost);
    // Those under a record that may be deleted, its answer lost, may be gone too.
    const unknown = byObject(this.under(unanswered));
    for (const [name, below] of unknown) this.unknown(name, below, objectApiName);
    // A call the run's file refused the line of was not sent, and the file
    // takes no line any more: told as answered, the run read as one that sent it.
    if (outcomes.length === 0 && this.deps.signal?.aborted !== true) return;
    for (const [name, below] of taken) {
      const maybe = new Set(unknown.get(name));
      this.deps.creations?.deleteAnswered?.(
        name,
        below.filter((id) => this.answers.get(idKey(id))?.success !== true && !maybe.has(id)),
      );
    }
  }

  /** Leave without an answer records of an object that hang from some of `parent` that may be deleted. */
  private unknown(objectApiName: string, ids: readonly string[], parent: string): void {
    for (const id of ids) this.left.delete(idKey(id));
    this.say(objectApiName, RUN_NOTES.goneWithTheirsUnknown(ids.length, objectApiName, parent));
  }

  /** Count deleted the records of an object that went with one they hang from. */
  private wentWith(objectApiName: string, ids: readonly string[]): void {
    for (const id of ids) {
      this.left.delete(idKey(id));
      this.answers.set(idKey(id), { id, success: true, errors: [] });
    }
    this.deps.onDeleted(objectApiName, ids, this.heldOf(ids));
  }

  /** Name in the run's file the records deleted that never come back. */
  private lose(records: readonly RecordTies[]): void {
    this.lost.push(...records);
    for (const [name, ids] of byObject(records)) this.deps.creations?.notComingBack?.(name, ids);
  }

  private heldOf(ids: readonly string[]): HeldStamp[] {
    return ids.flatMap((id) => {
      const stamp = this.held.get(idKey(id));
      return stamp ? [stamp] : [];
    });
  }

  private say(objectApiName: string, ...said: readonly string[]): void {
    const notes = this.notes.get(objectApiName) ?? [];
    for (const each of said) if (!notes.includes(each)) notes.push(each);
    this.notes.set(objectApiName, notes);
  }
}

/** The ids of `records`, by object. */
function byObject(records: readonly RecordTies[]): Map<string, string[]> {
  const ids = new Map<string, string[]>();
  for (const { objectApiName, id } of records) {
    const of = ids.get(objectApiName);
    if (of) of.push(id);
    else ids.set(objectApiName, [id]);
  }
  return ids;
}
