/**
 * The deletions a delta run carries in its target, a record that hangs from
 * another it deletes left to go with that one.
 *
 * Salesforce brings back from the recycle bin a record deleted with the one it
 * hangs from as that one comes back. One deleted on its own first, then the
 * record it hangs from, stays in the bin for good: seen live on a case, then a
 * contact, deleted before their account (`stuckOf` in `rewindDiff.ts`). A run
 * whose source had deleted a contact and its account sent the contact, then
 * the account, and its removal brought the account back without the contact.
 *
 * So a record is sent on its own only when nothing it hangs from may still be
 * deleted by the run: each object's turn comes with the children first
 * (`deletionOrder`), and those whose parent is to go later wait for it. The
 * parent deleted, they are the run's deletions as it is, named in its file
 * before the call that takes them. The parent kept in the target — for what
 * else hangs from it, or refused by the org — they go on their own, as they
 * would have, and a parent refused while they lived is sent once more.
 */

import { ACCOUNT, ACCOUNT_CONTACT_RELATION } from '../../core/common/platformRecords.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { limitSplitting } from '../../core/common/governorLimit.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { MAY_HAVE_BEEN_WRITTEN } from '../../core/engine/brokenCall.js';
import { freeAccounts } from '../../core/removal/contactRelations.js';
import { idLists } from '../dataops/RecordRemoval.js';
import type { OperationOutcome } from './DataSync.js';
import type { HeldStamp, SyncCreationRecorder } from './SyncRunCreations.js';
import type { TargetWriteFields } from './targetWriteFields.js';
import { WriteCancelledError } from './WriteCancelledError.js';

/** The records one read of what they hang from names. */
const RECORDS_PER_STATEMENT = 200;

const idKey = (id: string): string => id.slice(0, 15);

/** What the deletions are carried with. */
export interface DeletionsCarriedDeps {
  /** The objects to delete from, in the order their deletions go (`deletionOrder`). */
  order: readonly string[];
  /**
   * The records of the target the source's deletions name of an object, asked
   * of one still to come; none when they could not be told.
   */
  named: (objectApiName: string) => Promise<readonly string[]>;
  describe?: (objectApiName: string) => Promise<TargetWriteFields>;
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
  /** The run's file, which names a record before the call that takes it. */
  creations?: Pick<SyncCreationRecorder, 'toDelete' | 'deleting' | 'deleteAnswered'>;
  /** Told of the records deleted, sent or gone with the one they hang from. */
  onDeleted: (objectApiName: string, ids: readonly string[], held: readonly HeldStamp[]) => void;
  signal?: AbortSignal;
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
}

/** A record waiting for one it hangs from to be deleted. */
interface Waiting {
  id: string;
  objectApiName: string;
  /** The records of the target it hangs from that the run may delete, by key. */
  parents: ReadonlySet<string>;
}

/** See the module's comment. */
export class DeletionsCarried {
  /** Per object, the records its turn came with. */
  private readonly ofObject = new Map<string, readonly string[]>();
  /** The records the run may still delete, by key: named by the source's deletions, and not settled. */
  private readonly mayGo = new Set<string>();
  /** The objects still to come whose records are in {@link mayGo}. */
  private readonly told = new Set<string>();
  private readonly waiting = new Map<string, Waiting>();
  /** What the org answered of each record sent, by key; the one a record went with answered for it. */
  private readonly answers = new Map<string, OperationOutcome>();
  private readonly held = new Map<string, HeldStamp>();
  private readonly notes = new Map<string, string[]>();
  private readonly failures = new Map<string, string>();

  constructor(private readonly deps: DeletionsCarriedDeps) {}

  /** Per object, the records waiting to go with one they hang from, by key: they hold nothing back. */
  along(): ReadonlyMap<string, ReadonlySet<string>> {
    const along = new Map<string, Set<string>>();
    for (const [key, { objectApiName }] of this.waiting) {
      const keys = along.get(objectApiName);
      if (keys) keys.add(key);
      else along.set(objectApiName, new Set([key]));
    }
    return along;
  }

  /** Whether a record is deleted, or waits to go with the one it hangs from. */
  goes(id: string): boolean {
    return this.waiting.has(idKey(id)) || this.answers.get(idKey(id))?.success === true;
  }

  /**
   * Delete `ids` of an object whose turn came, but those that hang from a
   * record the run may still delete, which wait for it.
   *
   * @throws WriteCancelledError - Stopped: what was done is in {@link answered}.
   */
  async carry(objectApiName: string, ids: readonly string[]): Promise<void> {
    this.ofObject.set(objectApiName, ids);
    if (ids.length > 0) {
      for (const stamp of await this.deps.stamps(objectApiName, ids)) {
        this.held.set(idKey(stamp.id), stamp);
      }
      for (const id of ids) this.mayGo.add(idKey(id));
      const hangs = await this.hangingFrom(objectApiName, ids);
      const alone = ids.filter((id) => {
        const key = idKey(id);
        const parents = new Set(
          [...(hangs.get(key) ?? [])].filter((parent) => parent !== key && this.mayGo.has(parent)),
        );
        if (parents.size === 0) return true;
        this.waiting.set(key, { id, objectApiName, parents });
        return false;
      });
      await this.go(objectApiName, alone);
    }
    // Of its records the target keeps, none is deleted by the run any more.
    if (this.told.has(objectApiName)) {
      for (const id of await this.deps.named(objectApiName)) {
        if (!this.waiting.has(idKey(id))) this.mayGo.delete(idKey(id));
      }
    }
    await this.sendStaying();
  }

  /** Send what still waits once every object's turn came: records that hang from one another in a ring. */
  async rest(): Promise<void> {
    for (const { key, record } of [...this.waiting].map(([k, r]) => ({ key: k, record: r }))) {
      this.waiting.set(key, { ...record, parents: new Set() });
    }
    await this.sendStaying();
  }

  /** What became of the records an object's turn came with. */
  answered(objectApiName: string): DeletionsAnswered {
    const ids = this.ofObject.get(objectApiName) ?? [];
    const outcomes = ids.flatMap((id) => {
      const answer = this.answers.get(idKey(id));
      return answer ? [answer] : [];
    });
    const failure = this.failures.get(objectApiName);
    return {
      outcomes,
      notes: this.notes.get(objectApiName) ?? [],
      unanswered: outcomes.length < ids.length,
      ...(failure !== undefined ? { failure } : {}),
    };
  }

  /**
   * Of each of `ids`, the records it hangs from by a lookup whose record the
   * platform deletes with the one it names, toward an object whose turn did
   * not come yet, or its own. None for one the target would not read: sent on
   * its own, and said.
   */
  private async hangingFrom(
    objectApiName: string,
    ids: readonly string[],
  ): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
    const { order, describe, query, named, signal } = this.deps;
    const hangs = new Map<string, Set<string>>();
    if (!describe || !query) return hangs;
    const lookups = new Set<string>();
    for (const parent of order.slice(Math.max(0, order.indexOf(objectApiName)))) {
      const taken = await describe(parent).then(
        ({ deletedWith }) => deletedWith,
        () => undefined,
      );
      const naming = [...(taken ?? [])].filter((name) => name.startsWith(`${objectApiName}.`));
      if (naming.length === 0) continue;
      if (parent !== objectApiName && !this.told.has(parent)) {
        this.told.add(parent);
        for (const id of await named(parent)) this.mayGo.add(idKey(id));
      }
      for (const name of naming) lookups.add(name.slice(objectApiName.length + 1));
    }
    if (lookups.size === 0) return hangs;
    for (const list of idLists(ids, RECORDS_PER_STATEMENT)) {
      if (signal?.aborted) return hangs;
      let rows: ReadonlyArray<Record<string, unknown>>;
      try {
        const columns = ['Id', ...lookups].map((column) => assertSoqlIdentifier(column));
        rows = (await query(
          `SELECT ${columns.join(', ')} FROM ${assertSoqlIdentifier(objectApiName)} WHERE Id IN (${list})`,
        )) as ReadonlyArray<Record<string, unknown>>;
      } catch (err: unknown) {
        this.say(
          objectApiName,
          `What some records of ${objectApiName} hang from could not be read in the target ` +
            `(${extractErrorMessage(err)}): each was sent on its own, and the removal of the ` +
            'run cannot bring back one whose parent it deleted after.',
        );
        continue;
      }
      for (const row of rows) {
        if (typeof row.Id !== 'string') continue;
        const parents = new Set<string>();
        for (const lookup of lookups) {
          const parent = row[lookup];
          if (typeof parent === 'string' && parent !== '') parents.add(idKey(parent));
        }
        hangs.set(idKey(row.Id), parents);
      }
    }
    return hangs;
  }

  /**
   * Send records on their own, then what the org's refusals leave to do: the
   * records under one it refused go on their own, and it is sent once more
   * when one of them went, or a relation of its contacts did.
   */
  private async go(objectApiName: string, ids: readonly string[]): Promise<void> {
    await this.send(objectApiName, ids);
    const refusedAmong = (list: readonly string[]): string[] =>
      list.filter((id) => this.answers.get(idKey(id))?.success === false);
    const over = refusedAmong(ids).filter((id) => this.under([id]).size > 0);
    if (over.length > 0 && objectApiName === ACCOUNT) {
      await this.send(objectApiName, await this.freedOfRelations(over));
    }
    const still = refusedAmong(over);
    const below = new Map(still.map((id) => [id, [...this.under([id]).values()].flat()]));
    for (const id of refusedAmong(ids)) this.mayGo.delete(idKey(id));
    if (still.length === 0) return;
    await this.sendStaying();
    const again = still.filter((id) =>
      (below.get(id) ?? []).some((child) => this.answers.get(idKey(child))?.success === true),
    );
    await this.send(objectApiName, again);
  }

  /** Send on their own the waiting records nothing they hang from may be deleted by the run any more. */
  private async sendStaying(): Promise<void> {
    for (;;) {
      const staying = [...this.waiting.values()].filter(
        ({ parents }) => ![...parents].some((parent) => this.mayGo.has(parent)),
      );
      const next = this.deps.order.find((name) =>
        staying.some(({ objectApiName }) => objectApiName === name),
      );
      if (next === undefined) return;
      const ids = staying.filter((record) => record.objectApiName === next).map(({ id }) => id);
      for (const id of ids) this.waiting.delete(idKey(id));
      await this.go(next, ids);
    }
  }

  /**
   * The accounts of `refused` the org refused for a relation of one of their
   * contacts to another account, those relations deleted: it asks for it
   * before it deletes an account, and a contact that waits for its account
   * would otherwise go first, and never come back.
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
      this.say(
        ACCOUNT,
        `${gone.length} relation(s) to other accounts of the contacts that go with these accounts ` +
          'were deleted first, as Salesforce asks before it deletes an account: the removal of the ' +
          'run cannot bring those relations back.',
      );
      // One the source had deleted too waited for its contact: it is done.
      const own = gone.filter((id) => this.waiting.has(idKey(id)));
      this.wentWith(ACCOUNT_CONTACT_RELATION, own);
    }
    if (cancelled) throw cancelled;
    if (signal?.aborted) throw new WriteCancelledError(ACCOUNT, []);
    return freed;
  }

  /** Per object, the records that wait for one of `ids`, or for one that does, as far down as that goes. */
  private under(ids: readonly string[]): Map<string, string[]> {
    const children = new Map<string, string[]>();
    for (const [key, { parents }] of this.waiting) {
      for (const parent of parents) {
        const keys = children.get(parent);
        if (keys) keys.push(key);
        else children.set(parent, [key]);
      }
    }
    const under = new Map<string, string[]>();
    const met = new Set<string>();
    const next = ids.map(idKey);
    for (let key = next.pop(); key !== undefined; key = next.pop()) {
      for (const child of children.get(key) ?? []) {
        const record = this.waiting.get(child);
        if (met.has(child) || !record) continue;
        met.add(child);
        next.push(child);
        const list = under.get(record.objectApiName);
        if (list) list.push(record.id);
        else under.set(record.objectApiName, [record.id]);
      }
    }
    return under;
  }

  /** Send `ids`, and settle what the org answered, of them and of what waits for them. */
  private async send(objectApiName: string, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const { creations } = this.deps;
    // In the run's file before the call that takes them, each object under its name.
    const taken = this.under(ids);
    for (const [name, below] of taken) {
      creations?.toDelete?.(name, below, this.heldOf(below));
      try {
        await creations?.deleting?.(name, below);
      } catch {
        // The file takes no line any more: the call below is refused its own, and none goes.
      }
    }
    creations?.toDelete?.(objectApiName, ids, this.heldOf(ids));
    try {
      const { outcomes, notes } = await this.deps.write(objectApiName, ids);
      this.settle(objectApiName, ids, outcomes, taken);
      this.say(objectApiName, ...notes);
    } catch (err: unknown) {
      if (err instanceof WriteCancelledError) {
        this.settle(objectApiName, ids, err.written, taken);
        this.say(objectApiName, ...err.notes);
        throw err;
      }
      // Some of it may be done: what waited for them may be gone, and stays named.
      this.failures.set(objectApiName, extractErrorMessage(err));
      for (const id of ids) this.mayGo.delete(idKey(id));
      for (const [name, below] of taken) this.lost(name, below, objectApiName);
    }
  }

  /** Keep what the org answered of `ids`, sent in that order, and what went with those it deleted. */
  private settle(
    objectApiName: string,
    ids: readonly string[],
    outcomes: readonly OperationOutcome[],
    taken: ReadonlyMap<string, readonly string[]>,
  ): void {
    const deleted: string[] = [];
    const unknown: string[] = [];
    ids.forEach((id, at) => {
      const outcome = outcomes[at];
      if (outcome === undefined) return;
      this.answers.set(idKey(id), outcome);
      if (outcome.success) deleted.push(id);
      else if (outcome.errors.some((error) => error.includes(MAY_HAVE_BEEN_WRITTEN))) {
        unknown.push(id);
      }
    });
    for (const id of deleted) this.mayGo.delete(idKey(id));
    this.deps.onDeleted(objectApiName, deleted, this.heldOf(deleted));
    const gone = this.under(deleted);
    for (const [name, below] of gone) this.wentWith(name, below);
    // Those under a record that may be deleted, its answer lost, may be gone too.
    const lost = this.under(unknown);
    for (const [name, below] of lost) this.lost(name, below, objectApiName);
    // A call the run's file refused the line of was not sent, and the file
    // takes no line any more: told as answered, the run read as one that sent it.
    if (outcomes.length === 0 && this.deps.signal?.aborted !== true) return;
    for (const [name, below] of taken) {
      const unanswered = new Set(lost.get(name));
      this.deps.creations?.deleteAnswered?.(
        name,
        below.filter((id) => this.answers.get(idKey(id))?.success !== true && !unanswered.has(id)),
      );
    }
  }

  /** Leave without an answer records of an object that hang from some of `parent` that may be deleted. */
  private lost(objectApiName: string, ids: readonly string[], parent: string): void {
    for (const id of ids) {
      this.waiting.delete(idKey(id));
      this.mayGo.delete(idKey(id));
    }
    this.say(
      objectApiName,
      `Whether ${ids.length} record(s) of ${objectApiName} went with the record(s) of ${parent} ` +
        'they hang from is not known, the answer to that delete being lost: the next run looks ' +
        'for them.',
    );
  }

  /** Count deleted the records of an object that went with one they hang from. */
  private wentWith(objectApiName: string, ids: readonly string[]): void {
    for (const id of ids) {
      this.waiting.delete(idKey(id));
      this.mayGo.delete(idKey(id));
      this.answers.set(idKey(id), { id, success: true, errors: [] });
    }
    this.deps.onDeleted(objectApiName, ids, this.heldOf(ids));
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
