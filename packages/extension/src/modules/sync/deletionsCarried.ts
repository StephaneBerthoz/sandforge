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
 *
 * One someone changed in the target since the run began to read it, or while its
 * delete waited to go again, is left as it is, not sent again, and what it hangs
 * from stays with it. Those that go with another record are looked at before
 * the call that takes it, the others before their own.
 *
 * The relations of contacts to other accounts go with them, those a person
 * made too, which no deletion of the source names (`relationsTaken.ts`): what
 * they hold is kept before the first delete, and those gone for good are named
 * in the run's file with what the run deleted, for its removal to make again.
 */

import { leftAsChanged, leftWithWhatItHangsFrom } from '../../core/common/changedSinceSent.js';
import { ACCOUNT, ACCOUNT_CONTACT_RELATION } from '../../core/common/platformRecords.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { limitSplitting } from '../../core/common/governorLimit.js';
import { neverAnswered } from '../../core/engine/brokenCall.js';
import { freeAccounts } from '../../core/removal/contactRelations.js';
import { KeptAbove, type AboveOrg } from '../../core/removal/keptAbove.js';
import type { LookBefore } from '../../core/removal/unlessChanged.js';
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
import { relationsTaken } from './relationsTaken.js';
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
  ) => Promise<Pick<TargetWriteFields, 'deletedWith' | 'heldBy' | 'fields' | 'undeletable'>>;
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
  /**
   * Those of the records about to go with another that stay, someone having
   * changed them since the run read them. Absent, they go with it whatever
   * became of them; those {@link write} is sent are looked at by it.
   */
  staying?: LookBefore['staying'];
  /** Told what is still to go: what someone changed there is read before another delete dates it anew. */
  ahead?: LookBefore['ahead'];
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
  /**
   * Keep what the relations of contacts to other accounts hold, told before
   * the first delete that takes them: what the removal of the run makes them
   * again from. Absent for a run that keeps nothing.
   *
   * @throws When they could not be kept.
   */
  keepRelations?: (records: ReadonlyArray<Record<string, unknown>>) => Promise<void>;
}

/** The relations of contacts to other accounts gone for good with what a run deleted. */
export interface RelationsLost {
  /** Those whose values were kept: the removal of the run makes them again. */
  madeAgain: number;
  /** Those it cannot make again. */
  unkept: number;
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
  /**
   * Of those deleted, how many the recycle bin does not give back to the
   * removal of the run: with them, of the relations of contacts to accounts,
   * those a person made that went too.
   */
  notComingBack: number;
  /** Of an account's, those relations, when their object is none the run deletes from. */
  relationsNotComingBack?: number;
  /** Whether the recycle bin gives the object's records back only with another (`undeletable: false`). */
  onlyWithAnother?: true;
}

/** See the module's comment. */
export class DeletionsCarried {
  /** Per object, the records its turn came with. */
  private readonly ofObject = new Map<string, readonly string[]>();
  /** The records to delete the org did not answer of, by key. */
  private readonly left = new Map<string, RecordTies>();
  /** Those of the call about to go. */
  private sending: { objectApiName: string; records: number } | undefined;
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
  /** The relations of contacts to other accounts that go unnamed with what goes, by key. */
  private readonly beside = new Map<string, RecordTies>();
  /** Why what they hold was not kept. */
  private unkeptWhy: string;
  /** Why they could not all be read before they went. */
  private relationsWhy: string | undefined;
  /** What the records left as someone changed them hang from. */
  private readonly above: KeptAbove;

  constructor(private readonly deps: DeletionsCarriedDeps) {
    this.above = new KeptAbove(this.aboveOrg());
    this.gone = deps.gone ?? new DeletionsGone();
    deps.ahead?.deletes(() => this.toGo());
    this.unkeptWhy = deps.keepRelations
      ? 'they were not read before they went'
      : 'nothing this run deletes is copied here first';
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

  /**
   * Per object, how many records may still go, those of the call about to go
   * and those the org refused among them: no telling how many of an object
   * whose turn did not come.
   */
  private toGo(): Map<string, number> {
    const toGo = new Map<string, number>();
    const add = (objectApiName: string, records: number): void => {
      toGo.set(objectApiName, (toGo.get(objectApiName) ?? 0) + records);
    };
    for (const name of this.deps.objects) if (!this.ofObject.has(name)) add(name, Infinity);
    for (const { objectApiName } of this.left.values()) add(objectApiName, 1);
    for (const { record } of this.stays.values()) add(record.objectApiName, 1);
    if (this.sending) add(this.sending.objectApiName, this.sending.records);
    return toGo;
  }

  /** Whether a record is deleted, or still to go. */
  goes(id: string): boolean {
    return this.left.has(idKey(id)) || this.answers.get(idKey(id))?.success === true;
  }

  /** What the org answered of a record; the one it went with answered for it. */
  answerOf(id: string): OperationOutcome | undefined {
    return this.answers.get(idKey(id));
  }

  /** Why the relations of contacts to other accounts could not all be read; absent when they were. */
  get relationsUnread(): string | undefined {
    return this.relationsWhy;
  }

  /** The relations of contacts to other accounts gone for good, those the source deleted too. */
  get relationsLost(): RelationsLost {
    const lost = this.lost.filter((record) => record.objectApiName === ACCOUNT_CONTACT_RELATION);
    const madeAgain = lost.filter(({ valuesKept }) => valuesKept).length;
    return { madeAgain, unkept: lost.length - madeAgain };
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
    await this.takeRelations();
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
    const lost = this.lost.filter((record) => record.objectApiName === objectApiName);
    const notComingBack = lost.length;
    const onlyWithAnother = lost.some((record) => record.onlyWithAnother);
    // Said with the relations' own object, or with the accounts they went for.
    const relationsAt = this.deps.objects.includes(ACCOUNT_CONTACT_RELATION)
      ? ACCOUNT_CONTACT_RELATION
      : ACCOUNT;
    const { madeAgain, unkept } =
      objectApiName === relationsAt ? this.relationsLost : { madeAgain: 0, unkept: 0 };
    return {
      outcomes,
      notes: [
        ...(this.notes.get(objectApiName) ?? []),
        ...(notComingBack > 0 && objectApiName !== ACCOUNT_CONTACT_RELATION
          ? [
              onlyWithAnother
                ? RUN_NOTES.restoredOnlyWithAnother(notComingBack, objectApiName)
                : RUN_NOTES.notComingBack(notComingBack, objectApiName),
            ]
          : []),
        ...(madeAgain > 0 ? [RUN_NOTES.relationsMadeAgain(madeAgain)] : []),
        ...(unkept > 0 ? [RUN_NOTES.relationsUnkept(unkept, this.unkeptWhy)] : []),
      ],
      unanswered: outcomes.length < ids.length,
      ...(failure !== undefined ? { failure } : {}),
      notComingBack,
      ...(onlyWithAnother ? { onlyWithAnother } : {}),
      ...(objectApiName === ACCOUNT && relationsAt === ACCOUNT && madeAgain + unkept > 0
        ? { relationsNotComingBack: madeAgain + unkept }
        : {}),
    };
  }

  /**
   * Read the relations of contacts to other accounts that go with what is to
   * go, and keep what they hold, before the first delete that takes one.
   */
  private async takeRelations(): Promise<void> {
    const { describe, query, signal, keepRelations } = this.deps;
    const { relations, unread } = await relationsTaken([...this.left.values()], {
      ...(describe ? { describe } : {}),
      ...(query ? { query } : {}),
      ...(signal ? { signal } : {}),
    });
    this.relationsWhy = unread;
    if (unread !== undefined) this.say(ACCOUNT, RUN_NOTES.relationsUnread(unread));
    if (relations.length === 0) return;
    let kept = false;
    if (keepRelations) {
      try {
        await keepRelations(relations.map(({ record }) => record));
        kept = true;
      } catch (err: unknown) {
        this.unkeptWhy = extractErrorMessage(err);
      }
    }
    for (const relation of relations) {
      const key = idKey(relation.ties.id);
      const named = this.left.get(key);
      const ties: RecordTies = {
        ...(named ?? relation.ties),
        ...(kept ? { valuesKept: true as const } : {}),
      };
      (named ? this.left : this.beside).set(key, ties);
      this.gone.tie(ties);
    }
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
    /** Those refused that something kept from being deleted until then, gone since. */
    const freedSince = (): string[] =>
      refused().filter((id) => {
        const { at } = this.stays.get(idKey(id)) ?? { at: this.gone.now };
        return this.gone.freedSince(id, at);
      });
    if (objectApiName === ACCOUNT && refused().length > 0) {
      // The relation the org refused one for may have gone within the call, with
      // the account it led to: sent on its own instead, the contact came back no more.
      const freed = await this.freedOfRelations(refused());
      await this.call(objectApiName, [...new Set([...freed, ...freedSince()])]);
    }
    const holding = this.under(refused()).filter(({ mayRefuse }) => mayRefuse);
    if (holding.length === 0) return;
    for (const name of new Set(holding.map((record) => record.objectApiName))) {
      await this.go(name, this.of(name, holding));
    }
    await this.call(objectApiName, freedSince());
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
          // In the run's file before the call, as every record it deletes.
          this.deps.creations?.toDelete?.(objectApiName, ids, []);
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
        onDeleted: (relations) => {
          for (const { id } of relations) gone.push(id);
        },
        say: (reason) => this.say(ACCOUNT, reason),
      },
    );
    // One the source had deleted too was to go with its contact: it is done.
    this.wentWith(
      ACCOUNT_CONTACT_RELATION,
      gone.filter((id) => this.left.has(idKey(id))),
    );
    // Deleted on its own, none of them comes back.
    for (const id of gone) {
      if (!this.gone.knows(id)) {
        const made = { onlyWithAnother: true, unnamed: true } as const;
        this.gone.tie({ ...untied(ACCOUNT_CONTACT_RELATION, id), ...made });
      }
      this.beside.delete(idKey(id));
      this.lose(this.gone.went(id));
    }
    if (cancelled) throw cancelled;
    if (signal?.aborted) throw new WriteCancelledError(ACCOUNT, []);
    return freed;
  }

  /** The records still to go that hang from one of `ids`, or from one that does. */
  private under(ids: readonly string[]): RecordTies[] {
    return this.gone.under(ids, this.left);
  }

  /** The target as {@link KeptAbove} reads it: by the describes and the queries of the run. */
  private aboveOrg(): AboveOrg {
    const { describe, query } = this.deps;
    return {
      query: async (soql) => {
        if (!query) throw new Error('this run reads no record of the target');
        const records = [...(await query(soql))];
        return { records, totalSize: records.length };
      },
      describe: async (name) => {
        const { fields, deletedWith = [] } = (await describe?.(name)) ?? {};
        if (!fields) throw new Error(`the target did not describe ${name}`);
        return {
          fields: fields.map(({ name: field, isReference, referenceTo = [] }) => ({
            name: field,
            type: isReference ? 'reference' : 'string',
            referenceTo,
          })),
          childRelationships: [...deletedWith].map((lookup) => {
            const [childSObject, field] = lookup.split('.');
            return { childSObject, field, cascadeDelete: true };
          }),
        };
      },
      // Of a lookup to several objects, one this run deletes from is told by its ids.
      describeGlobal: async () => ({
        sobjects: [...this.ofObject].flatMap(([name, ids]) =>
          ids.length > 0 ? [{ name, keyPrefix: ids[0].slice(0, 3) }] : [],
        ),
      }),
    };
  }

  /** Of `ids`, those to send: what a record left as changed hangs from stays, and says why. */
  private sendable(ids: readonly string[]): readonly string[] {
    return ids.filter((id) => {
      const why = this.above.reasonOf(id);
      if (why === undefined) return true;
      this.left.delete(idKey(id));
      this.stays.delete(idKey(id));
      this.answers.set(idKey(id), { id, success: false, errors: [why] });
      return false;
    });
  }

  /** Of `ids`, those that take along no record of the run someone changed since it read it. */
  private async takingNoneChanged(ids: readonly string[]): Promise<readonly string[]> {
    const { staying } = this.deps;
    if (!staying) return ids;
    for (const [name, below] of byObject(this.under(ids))) {
      const left = await staying(name, below);
      if (left.size === 0) continue;
      for (const [id, { code, reason }] of left) {
        this.left.delete(idKey(id));
        this.stays.delete(idKey(id));
        this.answers.set(idKey(id), { id, success: false, errors: [`${code}: ${reason}`] });
      }
      await this.above.leave(name, [...left.keys()]);
    }
    return this.sendable(ids);
  }

  /** Send `asked`, and settle what the org answered, of them and of what goes with them. */
  private async call(objectApiName: string, asked: readonly string[]): Promise<void> {
    if (this.sendable(asked).length === 0) return;
    const { creations, whilePaused, signal } = this.deps;
    await whilePaused?.();
    if (signal?.aborted) throw new WriteCancelledError(objectApiName, []);
    const ids = await this.takingNoneChanged(this.sendable(asked));
    if (ids.length === 0) return;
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
    this.sending = { objectApiName, records: ids.length };
    try {
      const { outcomes, notes } = await this.deps.write(objectApiName, ids);
      this.settle(objectApiName, sent, outcomes, taken);
      this.say(objectApiName, ...notes);
      const changed = ids.filter((_, at) => leftWithWhatItHangsFrom(outcomes[at]?.errors));
      if (changed.length > 0) await this.above.leave(objectApiName, changed);
    } catch (err: unknown) {
      if (err instanceof WriteCancelledError) {
        this.settle(objectApiName, sent, err.written, taken);
        this.say(objectApiName, ...err.notes);
        throw err;
      }
      // Some of it may be done: what was to go with them may be gone, and stays named.
      this.failures.set(objectApiName, extractErrorMessage(err));
      for (const [name, below] of taken) this.unknown(name, below, objectApiName);
    } finally {
      this.sending = undefined;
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
        const below = this.gone.under([record.id], {
          get: (of) => this.left.get(of) ?? this.beside.get(of),
        });
        for (const each of below) {
          this.left.delete(idKey(each.id));
          this.beside.delete(idKey(each.id));
        }
        deleted.push(record.id);
        for (const each of below) if (!each.unnamed) along.push(each);
        for (const each of this.gone.went(record.id, below)) lost.push(each);
      } else if (outcome.errors.some(neverAnswered)) {
        unanswered.push(record.id);
      } else if (!leftAsChanged(outcome.errors)) {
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

  /** Name in the run's file the records deleted that never come back, those the source did not name too. */
  private lose(records: readonly RecordTies[]): void {
    for (const each of records) this.lost.push(each);
    for (const [name, ids] of byObject(records.filter(({ unnamed }) => unnamed))) {
      this.deps.onDeleted(name, ids, []);
    }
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
