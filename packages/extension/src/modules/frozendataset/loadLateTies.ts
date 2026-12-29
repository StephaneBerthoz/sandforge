/**
 * The emails a load finds in the target by their keys and ties to their
 * contacts: a load of 1.95 left them tied to nobody, or their contacts are
 * new, the ones before deleted by the purge.
 *
 * As it ties one, the platform deletes the task the email names, with what
 * was typed on it, and writes one a contact (`core/common/lateEmailTies.ts`).
 * The dataset's tasks went in beside those, each contact twice. So what the
 * task deleted held is given to the one in its place, and the dataset's tasks
 * are linked to the others (`loadEmailTasks.ts`).
 */

import type { FrozenEmailsTiedLate } from '@sandforge/shared';
import { TIED_TO } from '../../core/common/emailRelations.js';
import {
  LateEmailTies,
  reasonsOf,
  someIds,
  type LateTieWrites,
  type TaskField,
} from '../../core/common/lateEmailTies.js';
import { linkedWithoutNote, type SoqlQuery } from '../../core/common/platformRecords.js';
import type { LoadRecord } from './loadDirectRelations.js';

/** What the load asks the target, and writes it with. */
export interface LateTiesDeps {
  readonly query: SoqlQuery;
  readonly fields: () => Promise<readonly TaskField[] | undefined>;
  /** Has Production Guard judge a write of so many tasks: it throws one it refuses. */
  readonly judge: (operation: 'insert' | 'update' | 'delete', records: number) => Promise<void>;
  readonly writes: Required<LateTieWrites>;
}

const keyOf = (id: string): string => id.slice(0, 15);

/** One of a load: told the relations about to go, asked what became of the tasks once they went. */
export class LoadLateTies {
  private readonly ties: LateEmailTies;
  private emails = 0;

  constructor(private readonly deps: LateTiesDeps) {
    this.ties = new LateEmailTies(deps.query, deps.fields);
  }

  /** The tasks the platform wrote then, for the dataset's to be linked to: see {@link LateEmailTies.free}. */
  get free(): ReadonlySet<string> {
    return this.ties.free;
  }

  /**
   * Note the emails of the target, `reused` by the load, that `relations`
   * about to be sent tie, with the task each names. One reused is tied already.
   */
  async about(
    relations: readonly LoadRecord[],
    mapping: ReadonlyMap<string, string>,
    reused: ReadonlySet<string>,
  ): Promise<void> {
    const emails = new Set<string>();
    for (const { referenceId, fields } of relations) {
      const { EmailMessageId: email, [TIED_TO]: named } = fields;
      if (reused.has(referenceId) || typeof email !== 'string' || !reused.has(email)) continue;
      const id = mapping.get(email);
      if (id !== undefined && typeof named === 'string' && mapping.has(named)) emails.add(id);
    }
    this.emails = emails.size;
    await this.ties.about(emails);
  }

  /**
   * Put right the tasks of the emails noted, once the write of their relations
   * is through, however it ended. A task of the dataset found by its key, that
   * the platform deleted, is mapped to the one in its place, or is the load's
   * to write where there is none.
   *
   * @returns What the object's line says; nothing when none was tied, or
   *   nothing became of their tasks.
   */
  async settle(
    mapping: Map<string, string>,
    reused: Set<string>,
  ): Promise<FrozenEmailsTiedLate | undefined> {
    if (this.emails === 0) return undefined;
    const referenceOf = new Map([...mapping].map(([reference, id]) => [keyOf(id), reference]));
    const { judge, writes } = this.deps;
    const { moved, made, lost, without, deleted, twice, unread } = await this.ties.settle(
      (task) => referenceOf.has(keyOf(task)),
      {
        update: async (records) => {
          await judge('update', records.length);
          return writes.update(records);
        },
        insert: async (records) => {
          await judge('insert', records.length);
          return writes.insert(records);
        },
        remove: async (ids) => {
          await judge('delete', ids.length);
          return writes.remove(ids);
        },
      },
    );
    for (const [was, now] of moved) {
      const reference = referenceOf.get(keyOf(was));
      if (reference !== undefined) mapping.set(reference, now);
    }
    for (const was of lost.keys()) {
      const reference = referenceOf.get(keyOf(was));
      if (reference === undefined) continue;
      mapping.delete(reference);
      reused.delete(reference);
    }
    const given = moved.size - made.size;
    const leftOut = linkedWithoutNote(without);
    const notes = [
      ...(given > 0
        ? [
            `${given} task(s) the platform deleted as the load tied their emails: the ones it ` +
              'wrote in their place were given what they held',
          ]
        : []),
      ...(leftOut ? [`of these, ${leftOut}`] : []),
      ...(made.size > 0
        ? [
            `${made.size} task(s) the platform deleted as the load tied their emails to others: ` +
              'made again as they were',
          ]
        : []),
      ...(deleted.length > 0
        ? [
            `${deleted.length} task(s) the platform wrote for a contact who had theirs already: ` +
              'deleted',
          ]
        : []),
      ...(lost.size > 0
        ? [
            `${lost.size} task(s) the platform deleted as the load tied their emails, not made ` +
              `again, in the target's recycle bin (${someIds(lost.keys())}): ${reasonsOf(lost)}`,
          ]
        : []),
      ...(twice.size > 0
        ? [
            `${twice.size} task(s) the platform wrote for a contact who had theirs, for you to delete ` +
              `(${someIds(twice.keys())}): ${reasonsOf(twice)}`,
          ]
        : []),
      ...(unread !== undefined
        ? [`the tasks of the emails tied were not all looked up: one may stand twice. ${unread}`]
        : []),
    ];
    if (notes.length === 0) return undefined;
    const short = lost.size + twice.size + without.length > 0 || unread !== undefined;
    return { emails: this.emails, notes, ...(short ? { short: true as const } : {}) };
  }
}
