/**
 * The upserts of a run that no line of its file answers and that can have
 * created nothing: each row of theirs reaches a record the target held, named
 * on the call's `overwriting` line as it went.
 *
 * An upsert may create, so one a killed run had under way stayed named by
 * every removal after it, `partial`, for records "not in its file": of ten
 * accounts it wrote over, and named, all ten had their values from before
 * back, and its removal went on ending 3. Once the org can no longer be
 * running such a call, whatever it wrote is in the file, and is given back
 * with the rest, as after an update.
 *
 * A row no record is named for may have been created: its call stays out until
 * a sweep, or the person, settles it. So may one whose record was gone as the
 * call arrived, which the file cannot tell: a removal looks for the records
 * named before it takes the call for one that created nothing
 * (`upsertsMadeAnew.ts`).
 */

import { callLeftMs } from '../../core/common/callStillRunning.js';
import type { SyncRunCall } from './SyncRunCreations.js';
import type { UnansweredCall } from './unansweredCalls.js';

/** The upserts of a run, as the lines of its file say each goes. */
export class UpsertsSent {
  private readonly went = new Set<string>();

  private static key(objectApiName: string, at: string): string {
    return `${objectApiName} ${Date.parse(at)}`;
  }

  /** An upsert of `objectApiName` goes at `at`. */
  sent(objectApiName: string, at: string): void {
    this.went.add(UpsertsSent.key(objectApiName, at));
  }

  /**
   * The records `call` went to, each row of it on one its lines name, when it
   * is an upsert that has ended by now; undefined of any other call.
   *
   * @param overwrites - The calls that write records over and no line
   *   answers, with the records each names (`UnansweredCalls`).
   * @param now - Now, by the clock the calls are dated by, the machine's that
   *   sent them. What such a call wrote over waits for the org's own clock
   *   (`runCallsNow`): one ahead of it gives nothing back too early.
   */
  allNamed(
    call: SyncRunCall,
    overwrites: readonly UnansweredCall[],
    now: number,
  ): string[] | undefined {
    const key = UpsertsSent.key(call.objectApiName, call.at);
    if (call.job !== undefined || !this.went.has(key)) return undefined;
    if (callLeftMs(Date.parse(call.at), now) > 0) return undefined;
    const named = new Map<string, string>();
    for (const { objectApiName, at, job, ids } of overwrites) {
      if (job !== undefined || UpsertsSent.key(objectApiName, at) !== key) continue;
      for (const id of ids) named.set(id.slice(0, 15), id);
    }
    return named.size >= call.rows ? [...named.values()] : undefined;
  }
}
