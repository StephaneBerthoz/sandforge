/**
 * What someone else changed on a record in the moment before a rewind wrote
 * it, told once the rewind is through.
 *
 * A give-back reads the dates of its records again right before each write
 * (`changedSinceRead`), and leaves what someone changed. A change made
 * between that read and the write is written over, and the record does not
 * tell: a write makes its own date and its own user the record's
 * `LastModifiedDate`, `LastModifiedById` and `SystemModstamp`, and a REST
 * collection takes no condition on them. The one trace is the record's field
 * history, where the org keeps one: a line for each change of a field it
 * tracks, with who made it and when. Read back since the rewind began, the
 * lines of other users on records it gave their values back, dated no later
 * than its own write of them, are changes it may have written over.
 *
 * A field the org keeps no history of leaves none, and nothing tells of it:
 * the help and the page say so.
 */

import type { RewindWrittenOver } from '@sandforge/shared';
import * as z from 'zod';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { idLists } from '../dataops/RecordRemoval.js';
import { orgDateTime } from '../sync/SyncDelta.js';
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

/** See the module's comment. */
export class ChangesUnderWrites {
  /** Per object, the records given their values back. */
  private readonly givenBack = new Map<string, RecordKeySet>();

  /** Note what a call gave back, by the dates its writes left (`SyncRestoreOutcome.stamps`). */
  gaveBack(objectApiName: string, stamps: Readonly<Record<string, string>>): void {
    const ids = Object.keys(stamps);
    if (ids.length === 0) return;
    const held = this.givenBack.get(objectApiName) ?? new RecordKeySet();
    for (const id of ids) held.add(id);
    this.givenBack.set(objectApiName, held);
  }

  /**
   * The changes of others the rewind may have written over, per object and
   * user, and what could not be read of them, said. Neither when it is
   * stopped: a rewind stopped says so.
   */
  async read(from: UnderWritesRead): Promise<{ over: RewindWrittenOver[]; notes: string[] }> {
    const notes: string[] = [];
    const unread = (objectApiName: string, why: string): void => {
      notes.push(
        `The field history of the ${objectApiName} records given back could not be read (${why}): ` +
          'a change someone made in the moment before the rewind wrote over it would not be named.',
      );
    };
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
        notes,
      };
    } catch (err: unknown) {
      if (err instanceof OrgReadStopped || from.signal?.aborted) return { over: [], notes: [] };
      throw err;
    }
  }
}
