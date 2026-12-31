/**
 * What becomes of the records a clone starts from once their object is read:
 * those the source did not answer, and those no run writes, leave the scope
 * before anything is read under them, and a run left with none is refused.
 *
 * A clone put its records in scope by the ids it was given. One the source
 * does not hold, or that the filter given its own object leaves out, was not
 * written, while its contacts and its deals went in under no account, and the
 * run said success.
 */
import type { ForgeGraphNode, ForgeRootsFrom, ForgeRootsQuery } from '@sandforge/shared';
import { filterInWords } from '@sandforge/shared';
import { asId18 } from '../../../core/common/salesforceId.js';
import { assertSoqlIdentifier } from '../../../core/common/soqlValidator.js';
import { ForgeRunGateError, type ForgeGateStop } from '../ForgeRunGate.js';
import { entryOf } from '../objectNames.js';
import type { RecordScopeCache } from '../RecordScopeCache.js';
import { MAX_IDS_PER_STATEMENT } from '../ScopedSoqlBuilder.js';
import { NOTHING_WRITTEN } from '../ownerMapRefusal.js';
import type { ForgeStageConfig } from './ForgeStageConfig.js';
import type { RowsDue } from './RowsDue.js';
import { noClonableRootStop, rootsNotCloned, type RootNotCloned } from './rootsNotCloned.js';

/** The roots a run set out with, and those left out once their object is read. */
interface RootsSetOutWith {
  readonly from: ForgeRootsFrom;
  readonly query?: ForgeRootsQuery;
  readonly ids: ReadonlySet<string>;
  readonly fromTheJournal: boolean;
  readonly ofTheRunRetried?: true;
  goneSince?: ReadonlySet<string>;
  outsideFilter?: readonly string[];
  notCloned?: readonly RootNotCloned[];
}

/** What of a run this reads. */
export interface RunOfRoots {
  readonly config: Pick<
    ForgeStageConfig,
    'rootObjectApiName' | 'rootRecordId' | 'objectSoqlFilters' | 'writtenBefore'
  >;
  readonly roots?: RootsSetOutWith;
  readonly scopeCache: Pick<RecordScopeCache, 'forget'> | null;
  readonly idsRead: { has(id: string): boolean };
  readonly store?: { readonly resumes: boolean };
  /** What the runs before it were to write, and where those gone are told. */
  readonly due?: Pick<RowsDue, 'has' | 'startedFromGone'>;
}

/** Reads a statement of the source, every page of it. */
type ReadSource = (soql: string) => Promise<ReadonlyArray<Record<string, unknown>>>;

/**
 * The stop of a clone whose records, named by id, are none the run may read:
 * not in the source, or outside the filter it was given on their object. No
 * id is said, as no refusal says one.
 *
 * @param count - How many it was given.
 * @param filter - That filter, when there is one: which of the two it is, is
 *   then not known without another request, and both are said.
 */
export function noNamedRootStop(
  objectApiName: string,
  count: number,
  filter?: string,
): ForgeGateStop {
  const one = count === 1;
  const notThere = one
    ? `The ${objectApiName} record to clone is not in the source org`
    : `None of the ${count} ${objectApiName} records to clone is in the source org`;
  const [id, them] = one ? ['its id', 'it'] : ['their ids', 'them'];
  const message = filter
    ? `${notThere}, or the run’s filter on ${objectApiName} (${filterInWords(filter)}) leaves ${them} out: ` +
      `there is nothing to clone. Take that filter off, or check ${id}.`
    : `${notThere}, or the user connected there cannot see ${them}: there is nothing to clone. ` +
      `Check ${id}, and which org the run reads.`;
  return {
    code: 'NO_ROOTS',
    message: `${message} ${NOTHING_WRITTEN}`,
    roots: { objectApiName, named: true },
  };
}

/**
 * {@link noNamedRootStop} of a clone of one record, by what discovery counted
 * of it, its filter among what it counted by: said before the target is read,
 * and for no request more. Nothing when it is there, or was not counted.
 */
export function recordNotThereStop(
  root: Pick<ForgeGraphNode, 'objectApiName' | 'recordCount' | 'recordCountUnknown'> | undefined,
  filters: Readonly<Record<string, string>>,
): ForgeGateStop | undefined {
  if (!root || root.recordCount > 0 || root.recordCountUnknown === true) return undefined;
  return noNamedRootStop(root.objectApiName, 1, entryOf(filters, root.objectApiName));
}

/**
 * Of `ids`, those the source holds, whatever filter the run has on their object.
 *
 * @param withArchived - `read` answers the archived rows too, and with them
 *   those of the recycle bin, which the source holds no more.
 */
export async function heldInTheSource(
  objectApiName: string,
  ids: readonly string[],
  read: ReadSource,
  withArchived = false,
): Promise<string[]> {
  const held = new Set<unknown>();
  for (let at = 0; at < ids.length; at += MAX_IDS_PER_STATEMENT) {
    const listed = ids.slice(at, at + MAX_IDS_PER_STATEMENT).map((id) => `'${id}'`);
    const soql =
      `SELECT Id FROM ${assertSoqlIdentifier(objectApiName)} WHERE Id IN (${listed.join(', ')})` +
      (withArchived ? ' AND IsDeleted = false' : '');
    for (const row of await read(soql)) held.add(row['Id']);
  }
  return ids.filter((id) => held.has(id));
}

/**
 * Of a run that goes on from another, tell the roots that one read and the
 * source no longer holds, for one request when some are not read again. One
 * that was not there for it either was told then, and fails nothing; but a run
 * whose every root is missing has nothing left to start from, and says so.
 */
async function tellRootsGone(
  { config, roots, due, idsRead }: RunOfRoots,
  objectApiName: string,
  asked: readonly string[],
  rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
  read: ReadSource,
): Promise<void> {
  const again = new Set(rows.map((row) => row['Id']));
  const missing = asked.filter((id) => !again.has(id));
  if (missing.length === 0) return;
  // Outside the filter given on their object, they are there still. Unanswered,
  // the read of the object fails: said gone, they would be over a call cut.
  const held = new Set(await heldInTheSource(objectApiName, missing, read));
  const gone = missing.filter((id) => !held.has(id));
  if (roots) {
    roots.goneSince = new Set(gone);
    if (held.size > 0) roots.outsideFilter = [...held];
  }
  const known = (id: string): boolean =>
    config.writtenBefore.has(id) || idsRead.has(id) || due?.has(id) === true;
  due?.startedFromGone(objectApiName, missing.length === asked.length ? gone : gone.filter(known));
}

/**
 * Once the roots' object is read for the first time, take the roots the
 * source did not answer out of the scope, so that nothing is read under
 * them, and refuse a run whose records, named by id, are none of them there.
 * Of several, those the filter on their object leaves out are told from those
 * the source does not hold, for one request more.
 *
 * So with those read that no run writes ({@link rootsNotCloned}): they are
 * kept with why, for the result to say, and a run that read no other root is
 * refused, dry run included, whoever chose them. It wrote nothing, and ended
 * as a run that succeeds.
 *
 * Nothing leaves the scope for another object, nor of a run that resumes or
 * retries another: a root it wrote may have left the source since, and what is
 * under it still goes to the record written. The roots gone since are told
 * ({@link tellRootsGone}).
 *
 * @param rows - The rows the read answered.
 * @throws ForgeRunGateError (`NO_ROOTS`) when the run is left with no record.
 */
export async function leaveOutRootsNotRead(
  run: RunOfRoots,
  objectApiName: string,
  rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
  read: ReadSource,
): Promise<void> {
  const { config, roots, scopeCache } = run;
  if (!scopeCache || objectApiName !== config.rootObjectApiName) return;
  const asked = roots
    ? [...roots.ids]
    : config.rootRecordId !== undefined
      ? [config.rootRecordId]
      : [];
  const notCloned = rootsNotCloned(objectApiName, rows, asked);
  if (roots && notCloned.length > 0) roots.notCloned = notCloned;
  if (
    run.store?.resumes === true ||
    config.writtenBefore.size > 0 ||
    roots?.fromTheJournal === true ||
    roots?.ofTheRunRetried === true
  ) {
    return tellRootsGone(run, objectApiName, asked.map(asId18), rows, read);
  }
  const unread = asked.filter((id) => !run.idsRead.has(asId18(id)) && !run.idsRead.has(id));
  if (notCloned.length > 0) {
    if (notCloned.length === asked.length - unread.length) {
      throw ForgeRunGateError.of(noClonableRootStop(objectApiName, notCloned, unread.length));
    }
    scopeCache.forget(
      objectApiName,
      notCloned.map(({ id }) => id),
    );
  }
  if (unread.length === 0) return;
  const filter = entryOf(config.objectSoqlFilters, objectApiName);
  // Chosen by a query, none left is what the run says of its roots: gone.
  const named = roots === undefined || roots.query === undefined;
  if (rows.length === 0 && named) {
    throw ForgeRunGateError.of(noNamedRootStop(objectApiName, asked.length, filter));
  }
  // Left there, a lone root read under another form of its id would lose its scope.
  if (!roots) return;
  scopeCache.forget(objectApiName, unread);
  if (!named || !filter) return;
  try {
    roots.outsideFilter = await heldInTheSource(objectApiName, unread, read);
  } catch {
    // Not told apart, they are said as not in the source under the run's filter.
  }
}
