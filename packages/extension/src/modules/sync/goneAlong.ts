/**
 * What goes with the records a delta run deletes in its target: the platform
 * deletes along with a record what hangs from it by a lookup that cascades,
 * whoever made it.
 *
 * A task and the relation of a contact made by hand in the target went so with
 * the account and the contacts the source had deleted. The simulation said
 * three records to delete, the question the same, and the run three deleted:
 * nothing said that two more went, someone else's.
 *
 * They are read before the delete that takes them, level by level: what hangs
 * from a record that goes along goes too. Counted are the objects a person
 * works with, as the removal of a clone counts them (`workedObjects`): not the
 * history of a record, its sharing rows nor its feed. Left out are the records
 * the run deletes itself, counted already, and those the platform makes with
 * the one they hang from (`madeWithItsParent`): the own contact of a person
 * account. A lookup the org refuses the delete for takes nothing along
 * (`relationKindOf`).
 */

import type { SyncDeltaOutcome, SyncGoneAlong } from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { fieldsOfMadeWithItsParent, madeWithItsParent } from '../../core/common/platformRecords.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { relationKindOf } from '../dataops/empty/emptyRelations.js';
import { idLists, inPool } from '../dataops/RecordRemoval.js';
import { FORGE_QUERY_MAX_RECORDS } from '../forge/queryAllPages.js';
import type { WentAlong } from './broughtAlong.js';
import { idKey } from './deletionTies.js';
import type { TargetWriteFields } from './targetWriteFields.js';

/** Parents asked about in one statement. */
const PARENTS_PER_STATEMENT = 200;

/** Statements in flight at once. */
const READS_AT_ONCE = 4;

/**
 * Of the records of an object that go along with others, how many are read for
 * what hangs from them in turn: past that, the run says it did not read all.
 */
const FOLLOWED_MAX = 5_000;

/** What they are read with. */
export interface GoneAlongReads {
  describe?: (
    objectApiName: string,
  ) => Promise<Pick<TargetWriteFields, 'deletedWith' | 'heldBy' | 'fields'>>;
  query?: (soql: string) => Promise<readonly unknown[]>;
  /** The target's objects a person works with, by name. Absent, nothing is read. */
  objects?: () => Promise<WorkedObjects>;
  signal?: AbortSignal;
}

/** A record that goes along with one the run deletes. */
interface AlongRow {
  id: string;
  objectApiName: string;
  /** The records the run deletes it goes with, by key. */
  roots: Set<string>;
  /** Whether it is said: not one the platform made with the one it hangs from. */
  said: boolean;
}

/** A lookup whose record goes with the one it names. */
interface TakingLookup {
  child: string;
  field: string;
  /** What its rows are read with, to tell those the platform makes with their parent. */
  own: readonly string[];
}

/** The objects of the target a person works with, by name (`workedObjects`). */
export type WorkedObjects = { has: (objectApiName: string) => boolean };

/**
 * The lookups at an object whose record the platform deletes with the one it
 * names, those of the objects a person works with.
 *
 * @param parent - The object, and its describe's word on the lookups at it.
 */
export function lookupsTakenAlong(
  parent: { name: string } & Pick<TargetWriteFields, 'deletedWith' | 'heldBy'>,
  worked: WorkedObjects,
): Array<{ child: string; field: string }> {
  return [...(parent.deletedWith ?? [])].flatMap((lookup) => {
    const at = lookup.indexOf('.');
    const [child, field] = [lookup.slice(0, at), lookup.slice(at + 1)];
    if (!worked.has(child)) return [];
    const kind = relationKindOf(
      {
        childSObject: child,
        field,
        cascadeDelete: true,
        restrictedDelete: parent.heldBy?.has(lookup) === true,
      },
      parent.name,
    );
    return kind === 'cascade' ? [{ child, field }] : [];
  });
}

/** What goes along with the deletions of an object, as its notes and its outcome say it. */
export interface GoneAlongSaid {
  notes: string[];
  delta: Pick<SyncDeltaOutcome, 'goneAlong' | 'goneAlongUnread'>;
}

/** Counts per object as a sentence lists them. */
const listed = (along: readonly SyncGoneAlong[]): string =>
  along.map(({ objectApiName, records }) => `${objectApiName}: ${records}`).join(', ');

/** What a dry run says goes along with the records it would delete. */
export const wouldGoAlongWords = (
  records: number,
  objectApiName: string,
  along: readonly SyncGoneAlong[],
): string =>
  `With the ${records} record(s) of ${objectApiName} to delete, the target would also delete ` +
  `what hangs from them there, whoever made it: ${listed(along)}.`;

/** The same of a run that deleted them. */
export const wentAlongWords = (
  records: number,
  objectApiName: string,
  along: readonly SyncGoneAlong[],
): string =>
  `With the ${records} record(s) of ${objectApiName} deleted, the target also deleted what hung ` +
  `from them there, whoever made it: ${listed(along)}.`;

/** What a run and its dry run say when some of it could not be read. */
export const goneAlongUnreadWords = (objectApiName: string, why: string): string =>
  `What hangs in the target from the records of ${objectApiName} this run deletes could not all ` +
  `be read (${why}): more may go with them than is said.`;

/** See the module's comment. */
export class GoneAlong {
  /** The records the run deletes, by key: the object of each, and its id as given. */
  private readonly own = new Map<string, { objectApiName: string; id: string }>();
  private readonly rows = new Map<string, AlongRow>();
  /** Per object described, its lookups that take their record along. */
  private readonly taking = new Map<string, Promise<TakingLookup[]>>();
  private worked: ReturnType<NonNullable<GoneAlongReads['objects']>> | undefined;
  /** Per object the run deletes from, why what goes with its records was not all read. */
  private readonly short = new Map<string, string>();
  /** The records named gone already ({@link wentWith}). */
  private readonly named = new Set<string>();

  constructor(private readonly reads: GoneAlongReads) {}

  /**
   * Read what the target deletes along with `ids`, records of an object the
   * run is about to delete.
   */
  async under(objectApiName: string, ids: readonly string[]): Promise<void> {
    const { describe, query, objects, signal } = this.reads;
    for (const id of ids) this.own.set(idKey(id), { objectApiName, id });
    if (!describe || !query || !objects || ids.length === 0) return;
    let level = new Map<string, string[]>([[objectApiName, [...ids]]]);
    while (level.size > 0 && !signal?.aborted) {
      const next = new Map<string, string[]>();
      for (const [parent, parents] of level) {
        for (const row of await this.hangingFrom(objectApiName, parent, parents, describe, query)) {
          const held = next.get(row.objectApiName);
          if (held) held.push(row.id);
          else next.set(row.objectApiName, [row.id]);
        }
      }
      for (const [parent, parents] of next) {
        if (parents.length <= FOLLOWED_MAX) continue;
        this.cut(objectApiName, `past ${FOLLOWED_MAX} records of ${parent}`);
        next.set(parent, parents.slice(0, FOLLOWED_MAX));
      }
      level = next;
    }
  }

  /** Per object, how many records go along with those of `objectApiName`, once `goes` says which do. */
  with(objectApiName: string, goes: (id: string) => boolean = () => true): SyncGoneAlong[] {
    const counts = new Map<string, number>();
    for (const [key, row] of this.rows) {
      if (!row.said || this.own.has(key)) continue;
      const root = this.rootOf(row, goes);
      if (root === undefined || this.own.get(root)?.objectApiName !== objectApiName) continue;
      counts.set(row.objectApiName, (counts.get(row.objectApiName) ?? 0) + 1);
    }
    return [...counts].map(([object, records]) => ({ objectApiName: object, records }));
  }

  /**
   * What is said of `deleted` records of an object: what goes with those
   * `goes` answers for, and why more may.
   *
   * @param words - {@link wouldGoAlongWords} or {@link wentAlongWords}.
   */
  said(
    objectApiName: string,
    deleted: number,
    words: typeof wentAlongWords,
    goes?: (id: string) => boolean,
  ): GoneAlongSaid {
    if (deleted === 0) return { notes: [], delta: {} };
    const delta = this.of(objectApiName, goes);
    const { goneAlong: along, goneAlongUnread: unread } = delta;
    return {
      notes: [
        ...(along ? [words(deleted, objectApiName, along)] : []),
        ...(unread !== undefined ? [goneAlongUnreadWords(objectApiName, unread)] : []),
      ],
      delta,
    };
  }

  /** What goes with the records of an object `goes` answers for, and why more may. */
  of(objectApiName: string, goes?: (id: string) => boolean): GoneAlongSaid['delta'] {
    const along = this.with(objectApiName, goes);
    const unread = this.short.get(objectApiName);
    return {
      ...(along.length > 0 ? { goneAlong: along } : {}),
      ...(unread !== undefined ? { goneAlongUnread: unread } : {}),
    };
  }

  /** What goes along with every record read under, of any object, and why more may. */
  get all(): GoneAlongSaid['delta'] {
    const counts = new Map<string, number>();
    for (const [key, { objectApiName, said }] of this.rows) {
      if (said && !this.own.has(key))
        counts.set(objectApiName, (counts.get(objectApiName) ?? 0) + 1);
    }
    const [unread] = this.short.values();
    return {
      ...(counts.size > 0
        ? {
            goneAlong: [...counts].map(([object, records]) => ({ objectApiName: object, records })),
          }
        : {}),
      ...(unread !== undefined ? { goneAlongUnread: unread } : {}),
    };
  }

  /**
   * The records gone with `ids`, records the run deleted, told once each: what
   * the run's file names, for its removal to say what comes back with them.
   */
  wentWith(ids: readonly string[]): WentAlong[] {
    const deleted = new Set(ids.map(idKey));
    const went = new Map<string, WentAlong>();
    for (const [key, row] of this.rows) {
      if (!row.said || this.own.has(key) || this.named.has(key)) continue;
      const root = [...row.roots].find((each) => deleted.has(each));
      const under = root === undefined ? undefined : this.own.get(root)?.id;
      if (under === undefined) continue;
      this.named.add(key);
      const { objectApiName, id } = row;
      const of = went.get(objectApiName) ?? { objectApiName, rows: [] };
      of.rows.push({ id, under });
      went.set(objectApiName, of);
    }
    return [...went.values()];
  }

  /** The record of the run a row is said with: the first of those that take it and go. */
  private rootOf(row: AlongRow, goes: (id: string) => boolean): string | undefined {
    return [...row.roots].find((root) => goes(this.own.get(root)?.id ?? root));
  }

  private cut(objectApiName: string, why: string): void {
    if (!this.short.has(objectApiName)) this.short.set(objectApiName, why);
  }

  /** The records that hang from `parents` and go with them, met for the first time. */
  private async hangingFrom(
    rootObject: string,
    parent: string,
    parents: readonly string[],
    describe: NonNullable<GoneAlongReads['describe']>,
    query: NonNullable<GoneAlongReads['query']>,
  ): Promise<AlongRow[]> {
    let lookups: TakingLookup[];
    try {
      lookups = await this.lookupsAt(parent, describe);
    } catch (err: unknown) {
      this.cut(rootObject, extractErrorMessage(err));
      return [];
    }
    const lists = idLists(parents, PARENTS_PER_STATEMENT);
    // Past one statement's worth, a lookup no record of which names anything is
    // not asked again for each of them.
    const filled =
      lists.length > 1
        ? await inPool(
            lookups.map((lookup) => () => this.isFilled(lookup, query)),
            READS_AT_ONCE,
          )
        : lookups.map(() => true);
    const met: AlongRow[] = [];
    const reads = lookups
      .filter((_, at) => filled[at])
      .flatMap((lookup) => lists.map((list) => ({ lookup, list })));
    const answers = await inPool(
      reads.map(({ lookup, list }) => async (): Promise<ReadonlyArray<Record<string, unknown>>> => {
        if (this.reads.signal?.aborted) return [];
        const columns = [...new Set(['Id', lookup.field, ...lookup.own])];
        try {
          return (await query(
            `SELECT ${columns.map((column) => assertSoqlIdentifier(column)).join(', ')} ` +
              `FROM ${assertSoqlIdentifier(lookup.child)} ` +
              `WHERE ${assertSoqlIdentifier(lookup.field)} IN (${list})`,
          )) as ReadonlyArray<Record<string, unknown>>;
        } catch (err: unknown) {
          this.cut(rootObject, `${lookup.child}: ${extractErrorMessage(err)}`);
          return [];
        }
      }),
      READS_AT_ONCE,
    );
    answers.forEach((rows, at) => {
      const { child, field } = reads[at].lookup;
      if (rows.length >= FORGE_QUERY_MAX_RECORDS) {
        this.cut(rootObject, `past ${FORGE_QUERY_MAX_RECORDS} records of ${child}`);
      }
      for (const row of rows) {
        const [id, named] = [row['Id'], row[field]];
        if (typeof id !== 'string' || typeof named !== 'string') continue;
        const from = this.rootsOf(named);
        const held = this.rows.get(idKey(id));
        if (held) {
          for (const root of from) held.roots.add(root);
          continue;
        }
        const along: AlongRow = {
          id,
          objectApiName: child,
          roots: new Set(from),
          said: !madeWithItsParent(child, row),
        };
        this.rows.set(idKey(id), along);
        met.push(along);
      }
    });
    return met;
  }

  /** The records of the run one goes with: itself, or those of the one it goes along with. */
  private rootsOf(id: string): readonly string[] {
    const key = idKey(id);
    return this.own.has(key) ? [key] : [...(this.rows.get(key)?.roots ?? [])];
  }

  /** Whether some record of the lookup's object names one: a read the target refuses says it may. */
  private async isFilled(
    { child, field }: TakingLookup,
    query: NonNullable<GoneAlongReads['query']>,
  ): Promise<boolean> {
    try {
      const rows = await query(
        `SELECT Id FROM ${assertSoqlIdentifier(child)} ` +
          `WHERE ${assertSoqlIdentifier(field)} != null LIMIT 1`,
      );
      return rows.length > 0;
    } catch {
      return true;
    }
  }

  /** The lookups at an object whose record the platform deletes with the one named. */
  private lookupsAt(
    parent: string,
    describe: NonNullable<GoneAlongReads['describe']>,
  ): Promise<TakingLookup[]> {
    const known = this.taking.get(parent);
    if (known) return known;
    const read = (async () => {
      const { deletedWith, heldBy } = await describe(parent);
      if (!deletedWith) throw new Error(`its describe of ${parent} names no lookup at it`);
      this.worked ??= this.reads.objects?.();
      const worked = await this.worked;
      const taking: TakingLookup[] = [];
      const at = { name: parent, deletedWith, ...(heldBy ? { heldBy } : {}) };
      for (const { child, field } of worked ? lookupsTakenAlong(at, worked) : []) {
        const asked = fieldsOfMadeWithItsParent(child);
        const named =
          asked.length === 0
            ? new Set<string>()
            : new Set(((await describe(child)).fields ?? []).map(({ name }) => name));
        taking.push({ child, field, own: asked.filter((name) => named.has(name)) });
      }
      return taking;
    })();
    this.taking.set(parent, read);
    read.catch(() => {
      this.taking.delete(parent);
      this.worked = undefined;
    });
    return read;
  }
}
