/**
 * The lookups a run sent and left owed (`ForgeRunStore.leftOwed`), looked at
 * in the target before they are sent again.
 *
 * Nobody knows whether the call that carried them set them, and time went by
 * since: a part that takes the run up may come days later. Sent again unseen,
 * one would write over what someone set by hand meanwhile.
 */
import type { ExecutionObjectError, ForgeExecutorDeps } from '../ForgeExecutor.js';
import type { ForgeRunStore } from '../ForgeRunStore.js';
import type { PendingFkUpdate } from './BatchWriter.js';
import type { CycleFkPatchInput } from './CycleFkPatcher.js';
import { LookupsOwed, recordsOwing } from './lookupsOwed.js';
import { heldInTheTarget } from './RetriedRows.js';

/** What a second pass tells `store` of the updates it leaves owed; nothing of a run that keeps no journal. */
export function leftOwedIn(store: ForgeRunStore | undefined): CycleFkPatchInput['onLeftOwed'] {
  if (!store) return undefined;
  return (_objectApiName, update) => {
    for (const field of Object.keys(update)) {
      if (field !== 'Id') store.leftOwed(String(update['Id']), field);
    }
  };
}

/** The run the lookups are owed by. */
export interface RunOwingLookups {
  readonly store: ForgeRunStore | undefined;
  /** The record of the target each source id was given. */
  readonly remapper: { get(sourceId: string): string | undefined };
  readonly errors: ExecutionObjectError[];
  /** Takes those the target would not say of, for a pass to come; absent, they are reported. */
  readonly later?: PendingFkUpdate[];
}

/** The target the lookups are looked at in. */
export interface LookedAtIn {
  readonly queryRecords: ForgeExecutorDeps['queryRecords'];
  readonly targetOrgId: string;
}

/** An update, by the names of its fields; `Id` names its record. */
type Update = Readonly<Record<string, unknown>>;

/** Two ids of one record are the same whichever length they are written in. */
const sameRecord = (a: string, b: string | undefined): boolean =>
  b !== undefined && a.slice(0, 15) === b.slice(0, 15);

/**
 * `owed`, but for the lookups left owed that hold a record by now: the call
 * that carried one set it, or someone did, and it is owed no more. One the
 * target will not say it of stays owed, not sent, and reported unless a pass
 * is to come. One whose record is no longer there is sent: its refusal says so.
 */
export async function lookupsNotSetSince(
  org: LookedAtIn,
  owed: PendingFkUpdate[],
  { store, remapper, errors, later }: RunOwingLookups,
): Promise<PendingFkUpdate[]> {
  const byObject = new Map<string, PendingFkUpdate[]>();
  for (const update of owed) {
    if (!update.leftOwed && !store?.wasLeftOwed(update.newId, update.fieldName)) continue;
    const of = byObject.get(update.objectApiName) ?? [];
    of.push(update);
    byObject.set(update.objectApiName, of);
  }
  const settled = new Set<PendingFkUpdate>();
  const setByOthers = new LookupsOwed();
  for (const [objectApiName, updates] of byObject) {
    const { held, unread, why } = await heldInTheTarget(
      org,
      objectApiName,
      updates.map(({ newId }) => newId),
      [...new Set(updates.map(({ fieldName }) => fieldName))],
    );
    const notSaid = new LookupsOwed();
    for (const update of updates) {
      const { newId, fieldName, sourceRefId } = update;
      const key = newId.slice(0, 15);
      if (unread.has(key)) {
        if (later) later.push(update);
        else notSaid.add(objectApiName, { Id: newId, [fieldName]: null });
        settled.add(update);
        continue;
      }
      const value = held.get(key)?.[fieldName];
      if (typeof value !== 'string' || value === '') continue;
      settled.add(update);
      if (!sameRecord(value, remapper.get(sourceRefId))) {
        setByOthers.add(objectApiName, { Id: newId, [fieldName]: value });
      }
    }
    if (notSaid.count > 0) errors.push(notSaidReport(objectApiName, notSaid, why));
  }
  if (setByOthers.count > 0) errors.push(...setByOthers.list().map(setByOthersNote));
  return settled.size === 0 ? owed : owed.filter((update) => !settled.has(update));
}

/**
 * `owed` in two, for a pass that sends what it can and leaves the rest to one
 * to come: those whose record is in, and those whose record is not in yet or
 * that only an insert sets. The target is asked of the first alone: asked of
 * all at each object written, five hundred contacts took three reads an object.
 */
export function sentNowOrLater(
  owed: readonly PendingFkUpdate[],
  remapper: { get(sourceId: string): string | undefined },
): { now: PendingFkUpdate[]; later: PendingFkUpdate[] } {
  const now: PendingFkUpdate[] = [];
  const later: PendingFkUpdate[] = [];
  for (const update of owed) {
    const waits = update.insertOnly || remapper.get(update.sourceRefId) === undefined;
    (waits ? later : now).push(update);
  }
  return { now, later };
}

/** What the target holds of updates whose call had no answer. */
export interface LostUpdates {
  /** Of each, the lookups still empty; whole, one whose record is no longer there: its refusal says so. */
  readonly toSend: Update[];
  /** Of each, the lookups the call set. */
  readonly set: Update[];
  /** Those the target would not say of. */
  readonly notSaid: readonly Update[];
  readonly why?: string;
}

/**
 * What tells, of updates a job of the run may have carried out, those to send:
 * as {@link lookupsNotSetSince} does of lookups owed. A lookup someone set to
 * another record meanwhile is among none of them, and is said in `errors`.
 */
export function lostUpdatesIn(
  org: LookedAtIn,
  errors: ExecutionObjectError[],
): (objectApiName: string, updates: readonly Update[]) => Promise<LostUpdates> {
  return async (objectApiName, updates) => {
    const { held, unread, why } = await heldInTheTarget(
      org,
      objectApiName,
      updates.map(({ Id }) => String(Id)),
      [...new Set(updates.flatMap((update) => Object.keys(update)))].filter((f) => f !== 'Id'),
    );
    const toSend: Update[] = [];
    const set: Update[] = [];
    const notSaid: Update[] = [];
    const setByOthers = new LookupsOwed();
    for (const update of updates) {
      const { Id, ...lookups } = update;
      const key = String(Id).slice(0, 15);
      if (unread.has(key)) {
        notSaid.push(update);
        continue;
      }
      const now = held.get(key) ?? {};
      const [empty, ours, others]: Array<Record<string, unknown>> = [{}, {}, {}];
      for (const [field, value] of Object.entries(lookups)) {
        const holds = now[field];
        if (typeof holds !== 'string' || holds === '') empty[field] = value;
        else if (sameRecord(holds, String(value))) ours[field] = value;
        else others[field] = holds;
      }
      if (Object.keys(empty).length > 0) toSend.push({ Id, ...empty });
      if (Object.keys(ours).length > 0) set.push({ Id, ...ours });
      if (Object.keys(others).length > 0) setByOthers.add(objectApiName, { Id, ...others });
    }
    errors.push(...setByOthers.list().map(setByOthersNote));
    return { toSend, set, notSaid, ...(why === undefined ? {} : { why }) };
  };
}

/** Why a lookup the target would not say was still empty was not set. */
export function notSaidWhy(why = 'no reason given'): string {
  return (
    `The target did not say whether it is still empty (${why}): it was not set, which could ` +
    'have written over what someone set since.'
  );
}

/** The report of the lookups of `objectApiName` the target would not say were still empty: they stay owed. */
function notSaidReport(
  objectApiName: string,
  notSaid: LookupsOwed,
  why?: string,
): ExecutionObjectError {
  return {
    objectApiName: '__pass2__',
    stage: 'query',
    failedCount: notSaid.count,
    attemptedCount: notSaid.count,
    samples: notSaid
      .list()
      .slice(0, 3)
      .map((lookup) => ({
        recordSummary: `${objectApiName} ${recordsOwing(lookup)}: ${lookup.field} not set`,
        messages: [notSaidWhy(why)],
      })),
    lookupsOwed: notSaid.list(),
  };
}

/** The note on a lookup someone set since the run left it owed. */
function setByOthersNote(lookup: ReturnType<LookupsOwed['list']>[number]): ExecutionObjectError {
  return {
    objectApiName: lookup.objectApiName,
    stage: 'scope',
    failedCount: 0,
    attemptedCount: 0,
    samples: [
      {
        recordSummary: `${recordsOwing(lookup)}: ${lookup.field}`,
        messages: ['Set to another record since the run left it empty: left as it is.'],
      },
    ],
    lookupsSetSince: [lookup],
  };
}
