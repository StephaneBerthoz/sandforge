/**
 * What someone changed in the org between two sends of a call, and what a
 * record left as it is for that is answered (`sentAgain.ts`,
 * `deletedAgain.ts`).
 */
import {
  datedFrom,
  inList,
  keyOf,
  named,
  readRows,
  userOf,
  type Org,
  type RowsRead,
} from './seenInTheOrg.js';
import type { SentBefore } from '../engine/sameSentTwice.js';

/** What a row is refused with when someone changed its record while its call waited to go again. */
export { CHANGED_SINCE_SENT } from '../common/updateUnlessChanged.js';

/**
 * What a row is refused with instead when the org may have taken its update,
 * the answer lost, before someone changed the record: it may hold what was
 * sent, but for what they changed. What keeps an account of the values a run
 * wrote counts it as written ({@link mayHoldWhatWasSent}).
 */
export const MAY_BE_WRITTEN_THEN_CHANGED = 'MAY_BE_WRITTEN_THEN_CHANGED';
/** What is said of such a record. */
export const MAY_HOLD_THE_VALUES =
  'The answer to the update of this record was lost, and the record was changed in the org ' +
  'before the update could go again: the values of the run may have gone in before that change. ' +
  'Look at the record, and set there what it still lacks.';

/** Whether `errors`, of a row refused, say that its record may hold what was sent all the same. */
export function mayHoldWhatWasSent(errors: unknown): boolean {
  return (Array.isArray(errors) ? errors : [errors]).some((error: unknown) => {
    if (typeof error === 'string') return error.includes(MAY_BE_WRITTEN_THEN_CHANGED);
    const { statusCode, errorCode } = named(error);
    return (statusCode ?? errorCode) === MAY_BE_WRITTEN_THEN_CHANGED;
  });
}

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
}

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
  { firstSentAt, wentOnAt }: SentBefore,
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
  for (const { Id, LastModifiedDate, LastModifiedById: by, SystemModstamp } of rows) {
    const at = Date.parse(String(LastModifiedDate));
    const stamp = Date.parse(String(SystemModstamp));
    if (at >= from) touched.set(keyOf(Id), { at, by, own: at < after || at >= wentOn });
    else if (stamped && stamp >= after && stamp < wentOn) {
      touched.set(keyOf(Id), { at: stamp, by: undefined, own: false });
    }
  }
  return touched;
}

/** Tells whether a change is the sender's own: its user is read once, and only when it says so. */
export function ownTo(org: Org): (touched: Touched | undefined) => Promise<boolean> {
  let user: Promise<string | undefined> | undefined;
  return async (touched) =>
    touched?.own === true && keyOf(touched.by) === (await (user ??= userOf(org)));
}
