/**
 * What the user's own filter keeps out of a clone, counted in the source and
 * said among the run's notes.
 *
 * A filter on an object of the graph leaves part of the rows that go with the
 * records cloned: an account's open cases came and its closed ones did not,
 * and the object's own count, taken within the filter, said it was whole.
 */

import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import { assertSoqlIdentifier } from '../../../core/common/soqlValidator.js';
import { logger } from '../../../logger.js';
import type { ExecutionObjectError, FieldInfo, ForgeExecutorDeps } from '../ForgeExecutor.js';
import { noteOf, type RowsRead } from './LeftOutOfScope.js';
import { scopeOfTheRun } from './ParentsBrought.js';
import { CATALOG_OBJECTS, buildNodeQuery } from './ScopeResolver.js';

/**
 * Most statements whose rows are counted for one object, each with the filter
 * and without: past them, what they count is "at least".
 */
const MAX_STATEMENTS = 25;

/** The statements of the rows an object's read takes within its filter, and whether two may take the same row. */
interface Filtered {
  /** The `WHERE` of each, the filter not in it; empty for a whole table. */
  readonly where: readonly string[];
  readonly disjoint: boolean;
}

/** What the read of a node of a clone from records looks through: the rows under the parents in scope. */
function underTheParents(
  run: RowsRead,
  node: RowsRead['graph']['nodes'][number],
  fieldInfos: FieldInfo[],
  filter: string,
): Filtered {
  const parents = new Set(
    run.graph.edges
      .filter(({ targetObject }) => targetObject === node.objectApiName)
      .map(({ sourceObject }) => sourceObject),
  );
  const query = buildNodeQuery({
    ...scopeOfTheRun(run, CATALOG_OBJECTS),
    node,
    fieldInfos,
    fieldsLeftOut: run.config.fieldExclusions[node.objectApiName],
    extraWhere: filter,
    under: parents,
  });
  if (query.kind !== 'query') return { where: [], disjoint: true };
  // Each ends with the filter: the same statement without it counts the same
  // rows and those the filter keeps out, whatever the lists its ids are cut in.
  const suffix = ` AND (${filter})`;
  const where = query.statements.flatMap((soql) =>
    soql.endsWith(suffix)
      ? [soql.slice(soql.indexOf(' WHERE ') + ' WHERE '.length, -suffix.length)]
      : [],
  );
  const lookups = fieldInfos.filter(
    (field) => field.isReference && field.referenceTo?.some((object) => parents.has(object)),
  );
  return { where, disjoint: lookups.length === 1 };
}

/**
 * Add to the run's notes, for each object of the graph with a filter, how many
 * rows that filter kept out: of a clone from records, among those under the
 * records cloned; of whole tables, among all of them. Not of the roots, which
 * the user chose with their filter, nor of the catalog, read by what names it.
 *
 * @param readsArchived - Whether the run reads an object with its archived rows.
 */
export async function sayWhatFiltersLeftOut(
  run: RowsRead,
  { countRecords }: Pick<ForgeExecutorDeps, 'countRecords'>,
  readsArchived: (objectApiName: string) => boolean,
): Promise<void> {
  if (!countRecords) return;
  for (const node of run.graph.nodes) {
    const { objectApiName, included } = node;
    const filter = run.config.objectSoqlFilters?.[objectApiName];
    const read = run.preread.get(objectApiName);
    if (
      !filter ||
      !included ||
      !read ||
      run.failedObjects.has(objectApiName) ||
      run.notCreatable.has(objectApiName) ||
      run.config.referenceDataObjects.has(objectApiName) ||
      (run.scopeCache &&
        (objectApiName === run.config.rootObjectApiName || CATALOG_OBJECTS.has(objectApiName)))
    ) {
      continue;
    }
    const note = await noteOfTheFilter({
      objectApiName,
      filter,
      rows: run.scopeCache
        ? underTheParents(run, node, read.fieldInfos, filter)
        : { where: [''], disjoint: true },
      among: run.scopeCache ? ' under the records cloned' : '',
      archived: readsArchived(objectApiName),
      count: (soql, options) =>
        options
          ? countRecords(run.sourceOrgId, soql, options)
          : countRecords(run.sourceOrgId, soql),
    });
    if (note) run.errors.push(note);
  }
}

/** The note of the rows one filter kept out, or nothing when it kept out none. */
async function noteOfTheFilter(input: {
  objectApiName: string;
  filter: string;
  rows: Filtered;
  among: string;
  archived: boolean;
  count: (soql: string, options?: { all: true }) => Promise<number>;
}): Promise<ExecutionObjectError | undefined> {
  const { objectApiName, filter, rows, among, archived, count } = input;
  const counted = async (...terms: string[]): Promise<number> => {
    const where = [...terms, ...(archived ? ['IsDeleted = false'] : [])].filter(Boolean);
    const soql =
      `SELECT COUNT() FROM ${assertSoqlIdentifier(objectApiName)}` +
      (where.length > 0 ? ` WHERE ${where.join(' AND ')}` : '');
    return archived ? count(soql, { all: true }) : count(soql);
  };
  const way = `A clone without that filter reads`;
  const parts: number[] = [];
  try {
    for (const where of rows.where.slice(0, MAX_STATEMENTS)) {
      parts.push((await counted(where)) - (await counted(where, `(${filter})`)));
    }
  } catch (err) {
    logger.warn(
      `[forge] the ${objectApiName} records left out by the filter on it could not be counted: ${extractErrorMessage(err)}`,
    );
    // Said all the same: a run that says nothing reads as one that left nothing out.
    return noteOf(
      objectApiName,
      'left out by its filter, not counted',
      `The ${objectApiName} records${among} that the filter on ${objectApiName} leaves out could ` +
        `not be counted: any there is was left out. ${way} them.`,
    );
  }
  const adds = rows.disjoint || parts.length === 1;
  const exact = adds && parts.length === rows.where.length;
  const left = adds ? parts.reduce((sum, n) => sum + n, 0) : Math.max(0, ...parts);
  if (left <= 0) return undefined;
  const one = left === 1;
  return noteOf(
    objectApiName,
    `${exact ? '' : 'at least '}${left} left out by its filter`,
    `${exact ? '' : 'At least '}${left} ${objectApiName} ${one ? 'record' : 'records'}${among} ` +
      `${one ? 'was' : 'were'} left out by the filter on ${objectApiName}. ${way} ` +
      `${one ? 'it' : 'them'}.`,
  );
}
