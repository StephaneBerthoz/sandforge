/**
 * The reads of what changed since a checkpoint, for an object whose records
 * keep neither when they were last changed nor by whom: the relation of an
 * email, a topic's assignment. The org refuses a read that names
 * `LastModifiedDate` there, whole, so a rewind said of the relations of every
 * email that they could not be read, compared none of them, and ended
 * partial.
 *
 * Such a record is dated by its system stamp, which moves with every write,
 * and told by who made it. The checkpoint says which objects these are: it
 * keeps each stamp the object has. Elsewhere they are named
 * ({@link datedByStamp}).
 */

import type { CheckpointObject } from '@sandforge/shared';
import { EMAIL_RELATION } from './emailRelations.js';

/** What stands in for each column a record may not keep. */
const STAND_INS: ReadonlyArray<readonly [column: string, standIn: string]> = [
  ['LastModifiedDate', 'SystemModstamp'],
  ['LastModifiedById', 'CreatedById'],
];

/** A read of columns of one object, its columns apart from the rest. */
const READ = /^SELECT ([\w., ]+) FROM (\w+)\b([\s\S]*)$/i;

/** A page of a query's answer, as far as it is given its columns' names. */
interface Page {
  records: unknown[];
  nextRecordsUrl?: string;
}

/** What the reads need of an org, or of a lane of a reader. */
interface Queries {
  query(soql: string, options?: { scanAll?: boolean }): Promise<Page>;
  queryMore?(nextRecordsUrl: string): Promise<Page>;
}

/** An object, with the fields it keeps. */
export type Dated = Pick<CheckpointObject, 'objectApiName'> &
  Partial<Pick<CheckpointObject, 'fields'>>;

/** The columns each of `objects` keeps none of, with what stands in for them, by its name in lower case. */
function unkeptOf(objects: readonly Dated[]): Map<string, ReadonlyMap<string, string>> {
  return new Map(
    objects.flatMap(({ objectApiName, fields = [] }) => {
      const unkept = STAND_INS.filter(
        ([column, standIn]) => !fields.includes(column) && fields.includes(standIn),
      );
      return unkept.length > 0 ? [[objectApiName.toLowerCase(), new Map(unkept)] as const] : [];
    }),
  );
}

/**
 * `org`, its reads of those of `objects` that keep no last change sent for
 * what stands in for it, and answered under the names asked. `org` itself when
 * every object keeps one.
 */
export function readingByStamp<T extends Queries>(org: T, objects: readonly Dated[]): T {
  const unkept = unkeptOf(objects);
  if (unkept.size === 0) return org;
  /** What the rows of a cursor's next page are to be given, by its address. */
  const nextPages = new Map<string, ReadonlyMap<string, string>>();
  const answered = (page: Page, given: ReadonlyMap<string, string>): Page => {
    if (page.nextRecordsUrl !== undefined) nextPages.set(page.nextRecordsUrl, given);
    return {
      ...page,
      records: page.records.map((row) => {
        const named = { ...(row as Record<string, unknown>) };
        for (const [column, standIn] of given) named[column] = named[standIn];
        return named;
      }),
    };
  };
  const own: Queries = {
    query: async (soql, options) => {
      const [, columns, object, rest] = READ.exec(soql) ?? [];
      const standIns = object === undefined ? undefined : unkept.get(object.toLowerCase());
      if (standIns === undefined) return org.query(soql, options);
      const asked = columns.split(',').map((column) => column.trim());
      const given = new Map([...standIns].filter(([column]) => asked.includes(column)));
      if (given.size === 0) return org.query(soql, options);
      const sent = [...new Set(asked.map((column) => given.get(column) ?? column))];
      return answered(
        await org.query(`SELECT ${sent.join(', ')} FROM ${object}${rest}`, options),
        given,
      );
    },
    queryMore: async (nextRecordsUrl) => {
      if (!org.queryMore) throw new Error('This org reads no next page.');
      const page = await org.queryMore(nextRecordsUrl);
      const given = nextPages.get(nextRecordsUrl);
      nextPages.delete(nextRecordsUrl);
      return given === undefined ? page : answered(page, given);
    },
  };
  return new Proxy(org, {
    get(target, name) {
      if (name === 'query' || (name === 'queryMore' && target.queryMore)) return own[name];
      const value: unknown = Reflect.get(target, name, target);
      return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
    },
  });
}

/** The objects a run may write over whose records keep no date of their last change. */
const KEEP_NO_DATE: ReadonlySet<string> = new Set([EMAIL_RELATION, 'FeedComment']);

/**
 * `org`, the last change of a relation of an email and of a comment on a post
 * dated by their system stamp. Who made it stays asked, and refused: nothing
 * says who last changed them, and whoever made one, a colleague the run wrote
 * over, would be told to have changed it as the run wrote.
 */
export function datedByStamp<T extends Queries>(org: T, objectApiName: string): T {
  if (!KEEP_NO_DATE.has(objectApiName)) return org;
  return readingByStamp(org, [{ objectApiName, fields: ['SystemModstamp', 'LastModifiedById'] }]);
}

/** Whether every one of `objects` keeps when its records were last changed, and by whom. */
export function allKeepLastChange(objects: readonly Dated[]): boolean {
  return unkeptOf(objects).size === 0;
}
