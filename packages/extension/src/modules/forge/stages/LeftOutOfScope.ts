/**
 * What a clone from records leaves out, counted in the source and said among
 * the run's notes.
 *
 * A record under one the clone holds can name, in a lookup it may not leave
 * empty, a record outside the clone: the relation of a contact to another
 * account. It could not be written, so it is not read. And a clone does not
 * go down a lookup of an object at itself: an account's child accounts stay
 * out. The run said nothing of either.
 */

import { isSettableField, type ForgeGraph } from '@sandforge/shared';
import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import { logger } from '../../../logger.js';
import type { ExecutionObjectError, FieldInfo, ForgeExecutorDeps } from '../ForgeExecutor.js';
import {
  leftOutCounts,
  leftOutStatements,
  type InClause,
  type LeftOutRows,
} from '../ScopedSoqlBuilder.js';
import type { ForgeStageConfig } from './ForgeStageConfig.js';
import { objectsFiltered, scopeOfTheRun, type ScopeOfARun } from './ParentsBrought.js';
import type { RecordsNotWritten } from './recordsNotWritten.js';
import { CATALOG_OBJECTS, buildNodeQuery } from './ScopeResolver.js';

/** One object's rows: what its read left out, and what the run holds of it. */
export interface LeftOutInput {
  objectApiName: string;
  /** The rows under a parent in scope the object's read holds back; none when it holds back none. */
  leftOut: LeftOutRows | undefined;
  /** The rows the run holds: one held back by its read and read by its id all the same is not left out. */
  records: readonly Record<string, unknown>[];
  /** The user's filter on the object: a row it keeps out was not left out for its parent. */
  filter?: string;
  /** The objects a filter of the user's keeps records of out of the clone. */
  filtered?: ReadonlySet<string>;
  /** Counts the rows a `SELECT COUNT()` statement selects in the source. */
  count: (soql: string) => Promise<number>;
}

/** Most `SELECT COUNT()` one lookup of an object at itself is asked: past it, what they count is "at least". */
const MAX_COUNTS = 10;

/** A note of the run on `objectApiName`, which fails no record: `summary` in a list, then its sentence. */
export function noteOf(
  objectApiName: string,
  summary: string,
  sentence: string,
): ExecutionObjectError {
  return {
    objectApiName,
    stage: 'scope',
    failedCount: 0,
    attemptedCount: 0,
    samples: [{ recordSummary: `${objectApiName}: ${summary}`, messages: [sentence] }],
  };
}

/** Whether a row holds, in the lookup of `term`, one of its ids. */
function holds(term: InClause): (row: Readonly<Record<string, unknown>>) => boolean {
  return (row) => {
    const id = row[term.field];
    return typeof id === 'string' && term.ids.has(id);
  };
}

/**
 * Most `SELECT COUNT()` the rows one object leaves out for a parent outside
 * the clone are asked: past it, the run says it could not count them.
 */
const MAX_PARENT_COUNTS = 50;

/** The run's note of the rows left out for a parent outside the clone, or nothing when there is none. */
export async function leftOutForAParent(
  input: LeftOutInput,
): Promise<ExecutionObjectError | undefined> {
  const { objectApiName, leftOut, records, filter, filtered, count } = input;
  if (!leftOut) return undefined;
  const fields = leftOut.held.map((term) => term.field).join(' or ');
  const named = [...new Set(leftOut.held.flatMap((term) => term.objects))];
  const objects = named.join(' or ');
  // The record outside may be one under those cloned, which a filter leaves out.
  const kept = named.filter((object) => filtered?.has(object)).join(' or ');
  const byTheFilter = (which: 'that record' | 'those records'): string =>
    kept === '' ? '' : ` The filter on ${kept} may be what keeps ${which} out.`;
  // A record of a clone names no user of the source: a team member that is one
  // is brought by the owners kept, never by a clone of contacts.
  const usersKept = leftOut.held.some((term) => term.namesUsersToo)
    ? ' One that names a user comes when the clone keeps the same owners (--owners same).'
    : '';
  let left = 0;
  let exact = true;
  try {
    const { parts, disjoint } = leftOutCounts(objectApiName, leftOut, filter);
    const asked = parts.reduce((sum, part) => sum + part.plus.length + part.minus.length, 0);
    if (asked > MAX_PARENT_COUNTS) {
      throw new Error(`${asked} counts would be asked, past ${MAX_PARENT_COUNTS}`);
    }
    const counts: number[] = [];
    for (const { plus, minus } of parts) {
      let n = 0;
      for (const statement of plus) n += await count(statement);
      for (const statement of minus) n -= await count(statement);
      counts.push(n);
    }
    exact = disjoint || parts.length === 1;
    left = exact ? counts.reduce((sum, n) => sum + n, 0) : Math.max(...counts);
  } catch (err) {
    logger.warn(
      `[forge] the records of ${objectApiName} left out for a parent outside the clone could not be counted: ${extractErrorMessage(err)}`,
    );
    // Said all the same: a run that says nothing reads as one that left nothing out.
    return noteOf(
      objectApiName,
      'left out, not counted',
      `The ${objectApiName} records under the records cloned that name, in ${fields}, a record ` +
        `outside the clone could not be counted: any such record was left out, as it cannot be ` +
        `written without it. A clone that starts from those ${objects} records brings them.` +
        byTheFilter('those records') +
        usersKept,
    );
  }
  const under = leftOut.under.map(holds);
  const inside = leftOut.held.map(holds);
  left -= records.filter(
    (row) => under.some((test) => test(row)) && !inside.every((test) => test(row)),
  ).length;
  if (left <= 0) return undefined;
  const one = left === 1;
  return noteOf(
    objectApiName,
    `${exact ? '' : 'at least '}${left} left out`,
    `${exact ? '' : 'At least '}${left} ${objectApiName} ${one ? 'record' : 'records'} under the ` +
      `records cloned ${one ? 'was' : 'were'} left out: ${one ? 'it' : 'each'} names, in ` +
      `${fields}, a record outside the clone, which it cannot be written without. A clone that ` +
      `starts from ${one ? 'that' : 'those'} ${objects} ` +
      `${one ? 'record brings it' : 'records brings them'}.` +
      byTheFilter(one ? 'that record' : 'those records') +
      usersKept,
  );
}

/** What {@link leftOutUnderItself} reads of an object. */
export interface UnderItselfInput extends Pick<
  LeftOutInput,
  'objectApiName' | 'records' | 'filter' | 'count'
> {
  /** The object's lookup at itself. */
  field: string;
  /** Whether the clone starts from records of the object: the way to have more of them is its query. */
  isRoot: boolean;
  /**
   * The ids of the rows the clone reached from above: a root, or a row under
   * a record in scope. One read because a record names it — the account of the
   * contact cloned — was not asked for, and neither was what is under it.
   */
  reached: ReadonlySet<string> | undefined;
}

/**
 * The run's note of the rows of an object one of the rows cloned is the
 * parent of — an account's child accounts, a case's child cases — or nothing
 * when there is none. A clone does not go down a hierarchy: read level by
 * level, one account of a group would bring the group.
 */
export async function leftOutUnderItself(
  input: UnderItselfInput,
): Promise<ExecutionObjectError | undefined> {
  const { objectApiName, field, records, filter, count, isRoot, reached } = input;
  const ids = new Set(
    records.flatMap((r) => (typeof r['Id'] === 'string' && reached?.has(r['Id']) ? [r['Id']] : [])),
  );
  if (ids.size === 0) return undefined;
  const under = { field, ids };
  let left = 0;
  let exact = true;
  try {
    const statements = leftOutStatements(
      objectApiName,
      { under: [under], held: [], catalog: [] },
      filter,
    );
    exact = statements.length <= MAX_COUNTS;
    for (const statement of statements.slice(0, MAX_COUNTS)) left += await count(statement);
  } catch (err) {
    logger.warn(
      `[forge] the ${objectApiName} records under those cloned (${field}) could not be counted: ${extractErrorMessage(err)}`,
    );
    // Said all the same, as of those left out for a parent.
    return noteOf(
      objectApiName,
      `left out under ${field}, not counted`,
      `The ${objectApiName} records that name one of those cloned in ${field} could not be ` +
        `counted: any there is was left out, as a clone does not go down a lookup of an object at ` +
        `itself. ` +
        (isRoot
          ? 'A query that chooses them as well brings them, each under its parent.'
          : 'A clone that starts from them brings them.'),
    );
  }
  left -= records.filter(holds(under)).length;
  if (left <= 0) return undefined;
  const one = left === 1;
  const which = `${one ? 'that' : 'those'} ${objectApiName} ${one ? 'record' : 'records'}`;
  return noteOf(
    objectApiName,
    `${exact ? '' : 'at least '}${left} left out under ${field}`,
    `${exact ? '' : 'At least '}${left} ${objectApiName} ${one ? 'record' : 'records'} under ` +
      `those cloned ${one ? 'was' : 'were'} left out: ${one ? 'it names' : 'each names'} one of ` +
      `them in ${field}, and a clone does not go down a lookup of an object at itself. ` +
      (isRoot
        ? `A query that chooses ${which} as well brings ${one ? 'it, under its parent' : 'them, each under its parent'}.`
        : `A clone that starts from ${which} brings ${one ? 'it' : 'them'}.`),
  );
}

/** Of a run's state, what its reads took and what they were scoped by. */
export interface RowsRead extends ScopeOfARun {
  readonly config: ForgeStageConfig;
  readonly sourceOrgId: string;
  readonly graph: ForgeGraph;
  readonly preread: ReadonlyMap<
    string,
    { readonly fieldInfos: FieldInfo[]; readonly records: readonly Record<string, unknown>[] }
  >;
  readonly errors: ExecutionObjectError[];
  /** The records asked by id for the rows that need them, per object. */
  readonly askedForRowsThatNeedThem: ReadonlyMap<string, ReadonlySet<string>>;
  readonly idsRead: { has(id: string): boolean };
  /** The objects a read stopped at the cap on each object. */
  readonly cappedObjects: ReadonlySet<string>;
  readonly notWritten: Pick<RecordsNotWritten, 'noteOne'>;
}

/**
 * Note the records a filter of the user's keeps out of the clone, which a row
 * read names: the rows that cannot be written without one are held back, and
 * say so (`rowsThatNeedOne`). A deal's roles whose contacts the filter keeps
 * out were sent without them, each refused for its missing contact.
 */
export function noteWhatFiltersKeepOut(run: RowsRead): void {
  const { config, scopeCache, idsRead, notWritten } = run;
  for (const object of objectsFiltered(config) ?? []) {
    // The root's object is read by the root's id alone, and one mapped by name
    // says what it did not match: no filter is what kept their records out.
    if (
      object === config.rootObjectApiName ||
      config.referenceDataObjects.has(object) ||
      run.failedObjects.has(object) ||
      run.cappedObjects.has(object)
    ) {
      continue;
    }
    const named = [
      ...(scopeCache?.get(object) ?? []),
      ...(run.askedForRowsThatNeedThem.get(object) ?? []),
    ];
    for (const id of named) {
      if (!idsRead.has(id)) {
        notWritten.noteOne(id, `the filter on ${object} keeps it out of the clone.`);
      }
    }
  }
}

/**
 * Add to the run's notes what its reads left out, once every record is read:
 * of a clone from records only, and of a source the run can count in.
 */
export async function sayWhatIsLeftOut(
  run: RowsRead,
  countRecords: ForgeExecutorDeps['countRecords'],
): Promise<void> {
  const { config } = run;
  noteWhatFiltersKeepOut(run);
  if (!run.scopeCache || !countRecords) return;
  const count = (soql: string): Promise<number> => countRecords(run.sourceOrgId, soql);
  for (const node of run.graph.nodes) {
    const { objectApiName } = node;
    const read = run.preread.get(objectApiName);
    if (!read || run.failedObjects.has(objectApiName)) continue;
    const filter = config.objectSoqlFilters?.[objectApiName];
    const query = buildNodeQuery({
      ...scopeOfTheRun(run, CATALOG_OBJECTS),
      node,
      fieldInfos: read.fieldInfos,
      fieldsLeftOut: config.fieldExclusions[objectApiName],
    });
    const leftOut = query.kind === 'query' ? query.leftOut : undefined;
    const { records } = read;
    const about = { objectApiName, records, filter, count };
    const filtered = objectsFiltered(config);
    const notes = [await leftOutForAParent({ ...about, leftOut, filtered })];
    // The catalog is read by what the records name, never by what is under it.
    const atItself = CATALOG_OBJECTS.has(objectApiName)
      ? []
      : read.fieldInfos.filter(
          (f) =>
            f.isReference &&
            f.referenceTo?.length === 1 &&
            f.referenceTo[0] === objectApiName &&
            isSettableField(f) &&
            !config.fieldExclusions[objectApiName]?.includes(f.name),
        );
    const isRoot = objectApiName === config.rootObjectApiName;
    const reached = run.scopeCache.reachedOf(objectApiName);
    for (const { name } of atItself) {
      notes.push(await leftOutUnderItself({ ...about, field: name, isRoot, reached }));
    }
    run.errors.push(...notes.filter((note) => note !== undefined));
  }
}
