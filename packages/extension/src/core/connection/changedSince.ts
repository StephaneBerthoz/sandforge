/**
 * What someone changed in the org between two sends of a call, and what a
 * record left as it is for that is answered (`sentAgain.ts`,
 * `deletedAgain.ts`).
 */
import {
  datedFrom,
  inList,
  keyOf,
  readRows,
  userOf,
  type Org,
  type RowsRead,
} from './seenInTheOrg.js';
import type { SentBefore } from '../engine/sameSentTwice.js';

/** What is said of a record an update may have reached before someone changed it. */
export const MAY_HOLD_THE_VALUES =
  'The answer to the update of this record was lost, and the record was changed in the org ' +
  'before the update could go again: the values of the run may have gone in before that change. ' +
  'Look at the record, and set there what it still lacks.';

const CHANGED = 'This record was changed in the org before its call could go again: it was ';
/** What is said of a record its update left. */
export const NOT_WRITTEN_OVER = `${CHANGED}left as it is. Set there what the run was to give it, if it still lacks it.`;
/** What is said of a record its delete left. */
export const NOT_DELETED = `${CHANGED}not deleted. Look at what changed, and delete it if it is to go.`;
/** What is said of a record its undelete left in the bin. */
export const NOT_BROUGHT_BACK =
  'This record was deleted again in the org before its call could go again: it was left in the ' +
  'recycle bin. Bring it back from there if it is to come back.';

/** What the org answers of a row it refuses. */
export const refused = (
  id: string,
  statusCode: string,
  message: string,
  more: Readonly<Record<string, unknown>> = {},
): unknown => ({ id, success: false, errors: [{ statusCode, message, fields: [], ...more }] });

/** The row of a call taken together or not at all, one of the others not having gone. */
export const notSentWithIt = (id: string): unknown =>
  refused(id, 'ALL_OR_NONE_OPERATION_ROLLED_BACK', 'Not sent: another row of its call was not.');

/** A change the org dates of a record since its call was first sent. */
export interface Touched {
  /** When, by the clock of the org, in epoch milliseconds. */
  readonly at: number;
  /** Who made it, where the org names them. */
  readonly by: unknown;
  /** Whether it may be the sender's own, when its user made it. */
  readonly own: boolean;
  /** Whether it may be what a send whose answer was lost did, when its user made it: dated before that send broke. */
  readonly landed: boolean;
}

/** What the org dates the rows of one call within, in milliseconds. */
const TOGETHER_MS = 1_000;

/**
 * The records `ids` of `type` the org dates a change of since the send of
 * `before`, by their keys, with who made it. It dates to the second: one of the
 * very second the call went may have come before it, as one made once the
 * sender went on to other calls may come from those: either is its `own`,
 * when its user made it. Nothing of an object that dates no change.
 *
 * @param stamped - Whether to count a record the org stamped alone, as one
 *   brought back from the recycle bin.
 */
export async function touchedSince(
  org: Org,
  type: string,
  ids: readonly string[],
  { firstSentAt, wentOnAt, answerLost, lostAt = Infinity }: SentBefore,
  stamped = false,
): Promise<ReadonlyMap<string, Touched>> {
  const datedBy = (...fields: string[]): Promise<RowsRead | undefined> =>
    readRows(org, `SELECT Id, ${fields.join(', ')} FROM ${type} WHERE Id IN (${inList(ids)})`);
  // Some objects date their changes and name nobody.
  const dated =
    (await datedBy(
      'LastModifiedDate',
      'LastModifiedById',
      ...(stamped ? ['SystemModstamp'] : []),
    )) ?? (await datedBy('LastModifiedDate'));
  const touched = new Map<string, Touched>();
  if (dated === undefined) return touched;
  const { rows, ahead } = dated;
  const from = datedFrom(firstSentAt, ahead);
  const after = firstSentAt + ahead.most;
  const wentOn = wentOnAt === undefined ? Infinity : datedFrom(wentOnAt, ahead);
  const broke = answerLost ? lostAt + ahead.most : -Infinity;
  for (const { Id, LastModifiedDate, LastModifiedById: by, SystemModstamp } of rows) {
    const at = Date.parse(String(LastModifiedDate));
    const stamp = Date.parse(String(SystemModstamp));
    if (at >= from) {
      const own = at < after || at >= wentOn;
      touched.set(keyOf(Id), { at, by, own, landed: at < broke });
    } else if (stamped && stamp >= after && stamp < wentOn) {
      touched.set(keyOf(Id), { at: stamp, by: undefined, own: false, landed: false });
    }
  }
  return touched;
}

/**
 * Tells whether a change is the sender's own: its user is read once, and only
 * when `may` says that it may be, as {@link Touched.own} does unless told.
 */
export function ownTo(org: Org): (touched: Touched | undefined, may?: boolean) => Promise<boolean> {
  let user: Promise<string | undefined> | undefined;
  return async (touched, may = touched?.own === true) =>
    may && keyOf(touched?.by) === (await (user ??= userOf(org)));
}

/**
 * Of the records of a call that hold what it sent, those someone changed all
 * the same, in a field it does not carry: `changes` gives each its last change.
 * One by the user it is sent as may be what the org did of it, once the answer
 * of a send was lost: up to when the connection broke, or later when the org was
 * still at it. It then dates its records together, and none before.
 */
export async function changedBeside<Of>(
  changes: ReadonlyMap<Of, Touched>,
  own: ReturnType<typeof ownTo>,
  { answerLost }: Pick<SentBefore, 'answerLost'>,
): Promise<Of[]> {
  const theirs: Of[] = [];
  const byItsUser: Array<[Of, Touched]> = [];
  for (const [of, change] of changes) {
    // Of an object that names nobody, the date alone tells.
    const may = typeof change.by !== 'string' || (await own(change, true));
    if (may) byItsUser.push([of, change]);
    else theirs.push(of);
  }
  const wroteBy = Math.min(...byItsUser.map(([, { at }]) => at)) + TOGETHER_MS;
  const together = byItsUser.filter(([, { at }]) => at <= wroteBy);
  const stillAtIt =
    answerLost && together.length > 1 && together.every(([, { landed }]) => !landed);
  for (const [of, { at, own: itsOwn, landed }] of byItsUser) {
    if (!itsOwn && !landed && !(stillAtIt && at <= wroteBy)) theirs.push(of);
  }
  return theirs;
}
