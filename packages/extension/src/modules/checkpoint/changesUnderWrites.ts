/**
 * What someone else changed on a record in the moment before a rewind wrote
 * it, told once the rewind is through.
 *
 * A give-back reads the dates of its records again right before each write
 * (`changedSinceRead`), leaves what someone changed, and holds the write to
 * that read (`updateUnlessChanged`): the org refuses what was changed in
 * between. An org that does not take that date, or does not tell its clock,
 * may let one through, and the record does not tell: a write makes its own
 * date and its own user the record's `LastModifiedDate`, `LastModifiedById`
 * and `SystemModstamp`. The one trace is the record's field history, where the
 * org keeps one: a line for each change of a field it tracks, with who made it
 * and when. Read back since the rewind began, the lines of other users on
 * records it gave their values back, dated no later than its own write of
 * them, are changes it may have written over.
 *
 * A field the org keeps no history of leaves none, and nothing tells of it:
 * the help and the page say so. Nor is the history read once the rewind is
 * stopped, which stops it before its next call to the org: the changes it
 * wrote over until then are named by no one, and it says that. The rewind
 * that takes it up reads the history of its own writes alone, and says it too.
 */

import type { RewindWrittenOver } from '@sandforge/shared';
import * as z from 'zod';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { idLists } from '../dataops/RecordRemoval.js';
import { orgDateTime } from '../sync/SyncDelta.js';
import type { SyncRestoreOutcome } from '../sync/SyncRunRestore.js';
import { OrgReadStopped } from './compositeQueries.js';
import type { KeptDescribes } from './keptDescribes.js';
import { readStreams, soqlInstant, type ObjectRead } from './orgStreams.js';
import { RecordKeySet } from './spooledRunRecords.js';

/** The ids an entry names at most, as a residual's (`REWIND_RESIDUAL_IDS`). */
const IDS_NAMED = 50;

const historyDescribeSchema = z
  .object({
    name: z.string().optional(),
    childRelationships: z
      .array(
        z.object({ childSObject: z.string().optional(), field: z.string().optional() }).loose(),
      )
      .nullish(),
  })
  .loose();

/** Where an object's field history is kept: its object, and the field that names the record. */
export interface FieldHistory {
  object: string;
  parent: string;
}

/**
 * Where the org keeps the field history of the object `describe` describes:
 * `Case__c`'s in `Case__History`, an account's in `AccountHistory`, an
 * opportunity's in `OpportunityFieldHistory` — its `OpportunityHistory` holds
 * its stages, and no field. Undefined when its describe lists none, as of an
 * object whose fields the org tracks none of.
 */
export function fieldHistoryOf(describe: unknown): FieldHistory | undefined {
  const parsed = historyDescribeSchema.safeParse(describe);
  if (!parsed.success || parsed.data.name === undefined) return undefined;
  const { name } = parsed.data;
  const names = /__c$/i.test(name)
    ? [`${name.slice(0, -1)}History`]
    : name === 'Opportunity'
      ? [`${name}FieldHistory`]
      : [`${name}FieldHistory`, `${name}History`];
  for (const history of names) {
    const child = parsed.data.childRelationships?.find(
      ({ childSObject }) => childSObject?.toLowerCase() === history.toLowerCase(),
    );
    if (child?.childSObject !== undefined && child.field !== undefined) {
      return { object: child.childSObject, parent: child.field };
    }
  }
  return undefined;
}

/**
 * Whether a line of a field history is of one of `fields`, in lower case: a
 * lookup may be named without its `Id`, an address by itself, a person's name
 * whole, where the rewind writes the lookup, the address and the name by
 * their parts.
 */
function isOneOf(field: string, fields: ReadonlySet<string>): boolean {
  const name = field.toLowerCase();
  return (
    fields.has(name) ||
    fields.has(`${name}id`) ||
    fields.has(name.replace(/address$/, 'street')) ||
    fields.has(name.replace(/__(p?)c$/, '__street__$1s')) ||
    (name === 'name' && fields.has('lastname'))
  );
}

/** What the reads of a rewind's end are made with. */
export interface UnderWritesRead {
  /** The describes the rewind read, and what reads the org. */
  kept: KeptDescribes;
  /** When the rewind began, on the org's clock. */
  since: string;
  /** The users whose writes are the rewind's own. */
  own: readonly string[];
  /** When the rewind last wrote each record, by its key, in milliseconds. */
  stampOf: ReadonlyMap<string, number>;
  /** The fields a give-back may write of an object. */
  fieldsOf: (objectApiName: string) => readonly string[];
  signal?: AbortSignal;
}

/** What the reads of a rewind's end came to. */
export interface UnderWritesFound {
  over: RewindWrittenOver[];
  /** The objects it updated records of whose field history was not read for them all. */
  unread: string[];
  /** Why each was not, and what it leaves untold. */
  notes: string[];
}

/** See the module's comment. */
export class ChangesUnderWrites {
  /** Per object, the records given their values back. */
  private readonly givenBack = new Map<string, RecordKeySet>();
  /** The objects it sent an update of, and those the rewind it takes up had. */
  private readonly updated = new Set<string>();
  private readonly updatedBefore = new Set<string>();

  /** Note the objects the rewind this one takes up had updated records of, before it was stopped. */
  takesUp(objects: Iterable<string>): void {
    for (const objectApiName of objects) this.updatedBefore.add(objectApiName);
  }

  /** Note what a call gave back: whether it sent an update, and the dates its writes left. */
  gaveBack(
    objectApiName: string,
    { wrote, stamps }: Pick<SyncRestoreOutcome, 'wrote' | 'stamps'>,
  ): void {
    if (wrote) this.updated.add(objectApiName);
    const ids = Object.keys(stamps);
    if (ids.length === 0) return;
    const held = this.givenBack.get(objectApiName) ?? new RecordKeySet();
    for (const id of ids) held.add(id);
    this.givenBack.set(objectApiName, held);
  }

  /**
   * The changes of others the rewind may have written over, per object and
   * user, and what could not be read of them, said.
   */
  async read(from: UnderWritesRead): Promise<UnderWritesFound> {
    const notes: string[] = [];
    const unreadObjects = new Set<string>();
    const unread = (objectApiName: string, why: string): void => {
      unreadObjects.add(objectApiName);
      notes.push(
        `The field history of the ${objectApiName} records given back could not be read (${why}): ` +
          'an update the org let through over a change someone had just made would not be named.',
      );
    };
    const notRead = (objects: ReadonlySet<string>, words: (named: string) => string): void => {
      // An object known to keep no history had none to read.
      const kept = [...objects].filter((objectApiName) => {
        const describe = from.kept.bodies.get(objectApiName);
        return describe === undefined || fieldHistoryOf(describe) !== undefined;
      });
      if (kept.length === 0) return;
      for (const objectApiName of kept) unreadObjects.add(objectApiName);
      notes.push(
        `${words(kept.join(', '))} would not be named. Where such a change must not be lost, ` +
          'look for it in the field history Salesforce keeps of these records.',
      );
    };
    notRead(
      this.updatedBefore,
      (named) =>
        'This rewind takes up one stopped part way, and reads the field history of its own ' +
        `updates alone: an earlier update of ${named} records the org let through over a change ` +
        'someone had just made',
    );
    try {
      const found = await Promise.all(
        [...this.givenBack.keys()].map(async (objectApiName) => {
          try {
            const history = fieldHistoryOf(await from.kept.describeOf(objectApiName));
            return history ? [{ objectApiName, history }] : [];
          } catch (err: unknown) {
            if (err instanceof OrgReadStopped) throw err;
            unread(objectApiName, extractErrorMessage(err));
            return [];
          }
        }),
      );
      const histories = found.flat();
      const own = idLists(from.own);
      const reads = histories.map(({ objectApiName, history }): ObjectRead => {
        const parent = assertSoqlIdentifier(history.parent);
        return {
          objectApiName,
          soql:
            `SELECT ${parent}, Field, CreatedById, CreatedDate ` +
            `FROM ${assertSoqlIdentifier(history.object)} WHERE CreatedDate >= ${soqlInstant(from.since)}` +
            own.map((list) => ` AND CreatedById NOT IN (${list})`).join(''),
          scanAll: false,
        };
      });
      const byObject = histories.map(() => new Map<string, Map<string, string>>());
      const outcomes = await readStreams(
        from.kept.reader,
        reads,
        (index, rows) => {
          const { objectApiName, history } = histories[index];
          const given = this.givenBack.get(objectApiName);
          const fields = new Set(from.fieldsOf(objectApiName).map((name) => name.toLowerCase()));
          for (const row of rows) {
            const id = row[history.parent];
            const by = row.CreatedById;
            if (typeof id !== 'string' || typeof by !== 'string') continue;
            if (typeof row.Field !== 'string' || !isOneOf(row.Field, fields)) continue;
            const at = orgDateTime(row.CreatedDate);
            const wrote = from.stampOf.get(id.slice(0, 15));
            // Dated after its write, it is not under it: the read that ends the rewind names it.
            if (given?.has(id) !== true || at === null || wrote === undefined) continue;
            if (!(Date.parse(at) <= wrote)) continue;
            const ids = byObject[index].get(by) ?? new Map<string, string>();
            ids.set(id.slice(0, 15), id);
            byObject[index].set(by, ids);
          }
        },
        from.signal,
      );
      for (const outcome of outcomes) {
        if (!outcome.read) unread(outcome.objectApiName, outcome.reason);
      }
      return {
        over: histories.flatMap(({ objectApiName }, index) =>
          [...byObject[index]].map(([by, ids]) => ({
            objectApiName,
            by,
            count: ids.size,
            ids: [...ids.values()].slice(0, IDS_NAMED),
          })),
        ),
        unread: [...unreadObjects],
        notes,
      };
    } catch (err: unknown) {
      if (!(err instanceof OrgReadStopped) && !from.signal?.aborted) throw err;
      notRead(
        this.updated,
        (named) =>
          `The rewind was stopped before it read the field history of the ${named} records it ` +
          'had updated: an update the org let through over a change someone had just made',
      );
      return { over: [], unread: [...unreadObjects], notes };
    }
  }
}
