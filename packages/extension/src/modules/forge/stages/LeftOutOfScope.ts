/**
 * What a clone from records leaves out, counted in the source and said among
 * the run's notes.
 *
 * A record under one the clone holds can name, in a lookup it may not leave
 * empty, a record outside the clone: the relation of a contact to another
 * account. It could not be written, so it is not read — and the run said
 * nothing of it.
 */

import type { ForgeGraph } from '@sandforge/shared';
import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import { logger } from '../../../logger.js';
import type { ExecutionObjectError, FieldInfo, ForgeExecutorDeps } from '../ForgeExecutor.js';
import { leftOutStatements, type LeftOutRows } from '../ScopedSoqlBuilder.js';
import type { ForgeStageConfig } from './ForgeStageConfig.js';
import { scopeOfTheRun, type ScopeOfARun } from './ParentsBrought.js';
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
  /** Counts the rows a `SELECT COUNT()` statement selects in the source. */
  count: (soql: string) => Promise<number>;
}

/** The run's note of the rows left out for a parent outside the clone, or nothing when there is none. */
export async function leftOutForAParent(
  input: LeftOutInput,
): Promise<ExecutionObjectError | undefined> {
  const { objectApiName, leftOut, records, filter, count } = input;
  if (!leftOut) return undefined;
  let left = 0;
  let exact = true;
  try {
    const statements = leftOutStatements(objectApiName, leftOut, filter);
    const counts: number[] = [];
    for (const statement of statements) counts.push(await count(statement));
    // Under one lookup, no two statements count the same row; under several,
    // two may, and the largest is what is sure.
    exact = statements.length === 1 || leftOut.under.length === 1;
    left = exact ? counts.reduce((sum, n) => sum + n, 0) : Math.max(...counts);
  } catch (err) {
    logger.warn(
      `[forge] the records of ${objectApiName} left out for a parent outside the clone could not be counted: ${extractErrorMessage(err)}`,
    );
    return undefined;
  }
  const holds = (term: { field: string; ids: ReadonlySet<string> }) => {
    return (row: Record<string, unknown>): boolean => {
      const id = row[term.field];
      return typeof id === 'string' && term.ids.has(id);
    };
  };
  const under = leftOut.under.map(holds);
  const inside = leftOut.held.map(holds);
  left -= records.filter(
    (row) => under.some((test) => test(row)) && !inside.every((test) => test(row)),
  ).length;
  if (left <= 0) return undefined;
  const one = left === 1;
  const fields = leftOut.held.map((term) => term.field).join(' or ');
  const objects = [...new Set(leftOut.held.flatMap((term) => term.objects))].join(' or ');
  return {
    objectApiName,
    stage: 'scope',
    failedCount: 0,
    attemptedCount: 0,
    samples: [
      {
        recordSummary: `${objectApiName}: ${exact ? '' : 'at least '}${left} left out`,
        messages: [
          `${exact ? '' : 'At least '}${left} ${objectApiName} ${one ? 'record' : 'records'} ` +
            `under the records cloned ${one ? 'was' : 'were'} left out: ` +
            `${one ? 'it' : 'each'} names, in ${fields}, a record outside the clone, which it ` +
            `cannot be written without. A clone that starts from ` +
            `${one ? 'that' : 'those'} ${objects} ${one ? 'record brings it' : 'records brings them'}.`,
        ],
      },
    ],
  };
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
    const note = await leftOutForAParent({
      objectApiName,
      leftOut,
      records: read.records,
      filter,
      count,
    });
    if (note) run.errors.push(note);
  }
}
