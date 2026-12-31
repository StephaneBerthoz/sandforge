/**
 * Bringing back what a Sync run deleted: the records of the target a delta
 * run deleted because the source had deleted them (`DeletionsCarried`), as
 * the run named them in its file, taken out of the target's recycle bin by their ids — `undelete`, as a
 * DataOps restore brings back the records deleted since its snapshot.
 *
 * Tied by the write's key, they can be records the target held before any
 * run of SandForge. The removal of the run said nothing of them: it reported
 * success, and they stayed deleted until the bin was emptied. A record no
 * longer in the bin is gone for good, and counted so; one back in the org
 * already is counted apart, unless it came back with one the removal had just
 * brought back (`backWithAnother.ts`); what the org refuses is counted with why. One
 * emptied from the bin reads deleted as one still in it until the org forgets
 * it, a day later: only the answer to its undelete tells, "Entity is not in
 * the recycle bin", and the removal settles it once every undelete is through
 * ({@link SyncUndeleteInput.settleNotInBin}). So it does a record of an object
 * Salesforce never brings back on its own, "Entity type is not undeletable":
 * the relation of a contact came back with its contact, or never will. And one
 * still in the org whose delete the org may still be running is not back: it is
 * left for the next removal ({@link SyncUndeleteInput.stillRunning}).
 *
 * The removal of the run makes it before anything else it writes
 * (`SyncRunRemoval`): a record the run wrote over may name one of them.
 */

import type { SyncUndeleteObjectResult } from '@sandforge/shared';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { onOneLine } from '../../core/common/onOneLine.js';
import { NEVER_BY_ITS_OWN_UNDELETE } from '../../core/removal/recycleBin.js';
import { refusalWords } from '../../core/common/refusalWords.js';
import { idLists, RECORDS_PER_CALL } from '../dataops/RecordRemoval.js';
import { namesOf } from './callsDone.js';
import type { OthersMeanwhile } from '../forge/changedMeanwhile.js';
import { CLOCK_LEEWAY_MS, type RemovalOrg } from '../forge/ForgeRunRemoval.js';
import { BackWithAnother } from './backWithAnother.js';
import { orgAheadOf, stampsWritten, writerOnce } from './SyncRunRestore.js';
import { callOfRecord, countUnderway, type CallStillRunning } from './unansweredCalls.js';

/** Take records out of the recycle bin by their ids: jsforce's `conn.soap.undelete`. */
export type UndeleteCall = (ids: string[]) => Promise<unknown>;

/** What bringing back a run's deletions is given. */
export interface SyncUndeleteInput {
  org: Pick<RemovalOrg, 'query' | 'queryDeleted'> &
    Partial<Pick<RemovalOrg, 'serverTime' | 'userId' | 'dates' | 'noted'>>;
  /** What the run deleted that a removal brings back now (`syncUndeletePlan`). */
  plan: ReadonlyArray<{ objectApiName: string; ids: readonly string[] }>;
  undelete: UndeleteCall;
  /**
   * The records whose `LastModifiedDate` it says back once brought back
   * (`SyncUndeleteOutcome.stamps`): those an earlier run of the same target
   * names too — created it, wrote over it — whose removal would otherwise
   * read the undelete as a change since that run.
   */
  stampsFor?: (id: string) => boolean;
  /**
   * Whether the records the org answered are not in the recycle bin, though a
   * read had just found them there, or of an object it never brings back on
   * its own, are settled once every undelete is through
   * ({@link settleAnswered}): as the removal of a run asks it. A
   * rewind and its undo settle theirs themselves, with what they can make
   * again of them, and find them refused here.
   */
  settleNotInBin?: true;
  /**
   * Told each record it could not bring back, by the id the plan names it by,
   * and why: the reasons of the object's result are of all its records.
   */
  onRefused?: (id: string, why: string) => void;
  /** Told each record it found in the org already, by the id the plan names it by. */
  onAlreadyBack?: (id: string) => void;
  /**
   * The deletes of the run the org may still be running, read before
   * (`runCallsNow`). What a Bulk API job still runs over is not touched;
   * of a REST call, what is in the recycle bin comes back, and what is not is
   * yet to be deleted. Either way it stays to bring back.
   */
  stillRunning?: readonly CallStillRunning[];
  /**
   * What reads what others change, before each undelete: it dates and signs
   * the records above those it brings back, which the caller gives values
   * back to, or deletes, after.
   */
  others?: OthersMeanwhile;
  /** Stops it before its next call to the org. */
  signal?: AbortSignal;
}

/** What bringing them back did. */
export interface SyncUndeleteOutcome {
  objects: SyncUndeleteObjectResult[];
  /** The records still to bring back: refused, not reached, their delete still running. */
  left: string[];
  /**
   * The records neither in the recycle bin nor in the org: no longer to bring
   * back, as those it brought back are, but not in the org as they are.
   */
  gone?: string[];
  /**
   * The new id of each relation of a contact made again in place of one it
   * could not bring back, by the id that one had (`relationsMadeAgain`).
   */
  madeAgain?: Record<string, string>;
  /** Whether it wrote to the org. */
  wrote: boolean;
  /** Whether a stop ended it before it was through. */
  cancelled: boolean;
  /**
   * Of the records {@link SyncUndeleteInput.stampsFor} names, those it
   * brought back, or that came back with one it did, by id, with the
   * `LastModifiedDate` the org gives them, last modified by its user since it
   * began.
   */
  stamps: Record<string, string>;
}

/** Why records were refused, a few of each. */
const REASONS_KEPT = 5;

/** A record by its first fifteen characters. */
function recordKey(id: string): string {
  return id.slice(0, 15);
}

/** One record's answer to an undelete, as jsforce gives it. */
interface UndeleteAnswer {
  success?: boolean;
  errors?: Array<{ statusCode?: string; message?: string } | string>;
}

/** The org's reason for a refused record, in its words. */
function reasonOf(answer: UndeleteAnswer): string {
  const error = answer.errors?.[0];
  if (error === undefined) return 'The org gave no reason.';
  if (typeof error === 'string') return onOneLine(error);
  const code = error.statusCode ?? '';
  const message = refusalWords(error.message ?? '');
  return code && message ? `${code}: ${message}` : code || message || 'The org gave no reason.';
}

/**
 * The records of an object the org gave one same answer that their own
 * undelete never changes ({@link NEVER_BY_ITS_OWN_UNDELETE}), counted refused
 * in its result.
 */
interface AnsweredNever {
  result: SyncUndeleteObjectResult;
  ids: string[];
  answer: RegExp;
  words: string;
}

/**
 * Settle the records the org answered are not in the recycle bin, or of an
 * object it never brings back on its own, once every undelete is through, and
 * answer the ids no longer left to bring back, with those of them back in the
 * org and those gone for good:
 * - One live now came back with a record it hangs from, sent after it:
 *   brought back, as those the org answered so.
 * - Any other is gone for good, emptied from the bin or kept there for good,
 *   in words that say so. The org answers the
 *   same for one deleted with a record still in the bin, which comes back
 *   with that record: while any other record of the plan is still to bring
 *   back, it stays refused, for the next removal to try again.
 * - One whether it came back could not be read stays refused, as the org
 *   answered it.
 */
async function settleAnswered(
  org: Pick<RemovalOrg, 'query'>,
  answered: readonly AnsweredNever[],
  otherLeft: boolean,
): Promise<{ back: AnsweredNever[]; gone: string[] }> {
  const back: AnsweredNever[] = [];
  const gone: string[] = [];
  const stay: AnsweredNever[] = [];
  let unread = false;
  for (const each of answered) {
    const { result, ids } = each;
    const object = assertSoqlIdentifier(result.objectApiName);
    let present: Set<string>;
    try {
      present = new Set();
      for (const list of idLists(ids, RECORDS_PER_CALL)) {
        const read = await org.query(`SELECT Id FROM ${object} WHERE Id IN (${list})`);
        for (const key of keysOf(read.records)) present.add(key);
      }
    } catch {
      unread = true;
      continue;
    }
    const live = ids.filter((id) => present.has(recordKey(id)));
    if (live.length > 0) {
      result.refused -= live.length;
      result.undeleted += live.length;
      back.push({ ...each, ids: live });
    }
    const others = ids.filter((id) => !present.has(recordKey(id)));
    const said = result.reasons.findIndex((reason) => each.answer.test(reason));
    if (said >= 0) result.reasons.splice(said, 1, ...(others.length > 0 ? [each.words] : []));
    if (others.length > 0) stay.push({ ...each, ids: others });
  }
  // One not read may still be in the bin, and one of these come back with it.
  if (otherLeft || unread) return { back, gone };
  for (const { result, ids } of stay) {
    result.refused -= ids.length;
    result.goneForGood += ids.length;
    for (const id of ids) gone.push(id);
  }
  return { back, gone };
}

/** The ids a read answered with, by their first fifteen characters. */
function keysOf(records: readonly unknown[]): Set<string> {
  const keys = new Set<string>();
  for (const record of records) {
    const id = (record as { Id?: unknown }).Id;
    if (typeof id === 'string') keys.add(recordKey(id));
  }
  return keys;
}

/**
 * Bring back from the recycle bin what a run deleted: see the module's
 * comment. A call that fails outright counts the records it was for refused,
 * with why, and the next ones are tried all the same.
 */
export async function undeleteRunDeletions(input: SyncUndeleteInput): Promise<SyncUndeleteOutcome> {
  const objects: SyncUndeleteObjectResult[] = [];
  const left: string[] = [];
  const gone: string[] = [];
  let wrote = false;
  let cancelled = false;
  /** Which of what it finds back came with one it brought back; what a rewind tells itself. */
  const withAnother = input.settleNotInBin ? new BackWithAnother(input.org) : undefined;
  /** What the org answered its own undelete never brings back, per object of the plan and answer. */
  const answered: AnsweredNever[] = [];
  const stampsFor = input.stampsFor;
  const writerOf = writerOnce(input.org);
  const serverTime = input.org.serverTime?.bind(input.org);
  /** When it began, by the org's clock, give or take the drift; read only when stamped. */
  const from =
    stampsFor && serverTime
      ? Date.now() + (await orgAheadOf({ serverTime })) - CLOCK_LEEWAY_MS
      : Number.NaN;
  /** The delete of each record the org may still be running, by its first fifteen characters. */
  const running = callOfRecord(input.stillRunning);
  /**
   * The dates its undeletes left, read once they are all through: on what they
   * brought back, on what came back with it, found live as its own turn came —
   * a contact with its account —, and on a record a later one dated once more,
   * giving it back a lookup. A date of anyone else, or from before, is none.
   */
  const stampsLeft = async (): Promise<Record<string, string>> => {
    const stamps: Record<string, string> = {};
    if (!stampsFor || !wrote || !Number.isFinite(from)) return stamps;
    for (const { objectApiName, ids } of input.plan) {
      const object = assertSoqlIdentifier(objectApiName);
      const named = ids.filter((id) => stampsFor(id));
      Object.assign(stamps, await stampsWritten(input.org, object, named, from, writerOf));
    }
    return stamps;
  };
  for (const { objectApiName, ids: planned } of input.plan) {
    const result: SyncUndeleteObjectResult = {
      objectApiName,
      planned: planned.length,
      undeleted: 0,
      alreadyBack: 0,
      goneForGood: 0,
      refused: 0,
      reasons: [],
    };
    objects.push(result);
    const reason = (words: string): void => {
      if (result.reasons.length < REASONS_KEPT && !result.reasons.includes(words)) {
        result.reasons.push(words);
      }
    };
    /** Left for the next removal: the org may still be deleting it. */
    const toCome = (id: string, one: CallStillRunning): void => {
      countUnderway(result, one);
      reason(one.why);
      left.push(id);
    };
    const ids: string[] = [];
    for (const id of planned) {
      const one = running.get(recordKey(id));
      if (one?.call.job !== undefined) toCome(id, one);
      else ids.push(id);
    }
    const object = assertSoqlIdentifier(objectApiName);
    const never = NEVER_BY_ITS_OWN_UNDELETE.map((each) => ({ ...each, ids: [] as string[] }));
    for (let at = 0; at < ids.length; at += RECORDS_PER_CALL) {
      const batch = ids.slice(at, at + RECORDS_PER_CALL);
      if (cancelled || input.signal?.aborted) {
        cancelled = true;
        result.notReached = (result.notReached ?? 0) + batch.length;
        left.push(...batch);
        continue;
      }
      const [list] = idLists(batch, RECORDS_PER_CALL);
      let inBin: Set<string>;
      let present: Set<string>;
      try {
        inBin = keysOf(
          (
            await input.org.queryDeleted(
              `SELECT Id FROM ${object} WHERE Id IN (${list}) AND IsDeleted = true`,
            )
          ).records,
        );
        present = keysOf(
          (await input.org.query(`SELECT Id FROM ${object} WHERE Id IN (${list})`)).records,
        );
      } catch (err: unknown) {
        const why = `The recycle bin could not be read: ${extractErrorMessage(err)}`;
        result.refused += batch.length;
        reason(why);
        left.push(...batch);
        for (const id of batch) input.onRefused?.(id, why);
        continue;
      }
      const back = batch.filter((id) => inBin.has(recordKey(id)));
      const foundBack: string[] = [];
      for (const id of batch) {
        if (inBin.has(recordKey(id))) continue;
        const one = running.get(recordKey(id));
        if (one) {
          toCome(id, one);
          continue;
        }
        if (present.has(recordKey(id))) {
          foundBack.push(id);
          input.onAlreadyBack?.(id);
          continue;
        }
        result.goneForGood++;
        gone.push(id);
      }
      const cameBack = (await withAnother?.among(objectApiName, foundBack)) ?? 0;
      result.undeleted += cameBack;
      result.alreadyBack += foundBack.length - cameBack;
      if (back.length === 0) continue;
      let answers: UndeleteAnswer[];
      try {
        wrote = true;
        const { dates, noted } = input.org;
        const { others } = input;
        const bring = (): Promise<unknown> => input.undelete(back);
        withAnother?.begins();
        const send = (): Promise<unknown> =>
          noted
            ? noted(
                {
                  doing: 'undelete',
                  objectApiName: object,
                  rows: back.length,
                  ...namesOf(back),
                },
                bring,
              )
            : bring();
        // Noted once that is read, as it goes: killed at the read, it never left.
        const undelete = (): Promise<unknown> =>
          others ? others.around({ objectApiName, does: 'undelete' }, send) : send();
        // It gives a contact role back to its opportunity, a lookup it cleared
        // to the record that held it: those are dated anew, another run's too.
        const answer = await (dates ? dates.undeleting(objectApiName, back, undelete) : undelete());
        const rows = Array.isArray(answer)
          ? (answer as UndeleteAnswer[])
          : [answer as UndeleteAnswer];
        answers = back.map((_, place) => rows[place] ?? { success: false });
      } catch (err: unknown) {
        const words = extractErrorMessage(err);
        answers = back.map(() => ({ success: false, errors: [words] }));
      }
      answers.forEach((answer, place) => {
        if (answer.success === true) {
          result.undeleted++;
          return;
        }
        const why = reasonOf(answer);
        result.refused++;
        reason(why);
        left.push(back[place]);
        input.onRefused?.(back[place], why);
        never.find(({ answer: said }) => said.test(why))?.ids.push(back[place]);
      });
    }
    for (const each of never) if (each.ids.length > 0) answered.push({ result, ...each });
  }
  const count = answered.reduce((sum, { ids }) => sum + ids.length, 0);
  if (!input.settleNotInBin || count === 0 || cancelled || input.signal?.aborted) {
    return { objects, left, gone, wrote, cancelled, stamps: await stampsLeft() };
  }
  const settled = await settleAnswered(input.org, answered, left.length > count);
  const through = new Set([...settled.back.flatMap(({ ids }) => ids), ...settled.gone]);
  return {
    objects,
    left: left.filter((id) => !through.has(id)),
    gone: [...gone, ...settled.gone],
    wrote,
    cancelled,
    stamps: await stampsLeft(),
  };
}

/**
 * Records a removal left deleted that the run deleted: refused, gone for
 * good, not reached, or whose delete the org may still be running.
 */
export function undeleteLeftOver(object: SyncUndeleteObjectResult): number {
  return object.refused + object.goneForGood + (object.notReached ?? 0) + (object.underway ?? 0);
}
