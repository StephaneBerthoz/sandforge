/**
 * The calls an attempt left without an answer, as the attempt after it finds
 * them: done, or not.
 *
 * An undo of an emptying was killed during its undelete, and the org went on
 * with it. The undo after it found every record back, sent nothing, and ended
 * well; the note of the first one's call stayed, and a rewind of the org was
 * refused ten minutes for a call the org was through with.
 *
 * A call of 200 records at most is run whole: what this attempt finds as the
 * call was to leave it, before it sends anything of it itself, says that the
 * org ran it. So a call is over once every record it names was found so, or is
 * one the org refuses this attempt too. One whose record this attempt had to
 * write itself is not known to have run: it may still come, and its note stays.
 *
 * Nothing is asked of the org for it: this says what the attempt read anyway.
 */

import { callsLeftOf, type CallDoing, type CallLeftOut, type CallsOutOptions } from './callsOut.js';

/** A record by its first fifteen characters. */
const keyOf = (id: string): string => id.slice(0, 15);

/** One call left, and what was said of its records so far. */
interface CallToTell {
  call: CallLeftOut;
  /** The records nothing was said of yet. */
  untold: Set<string>;
  found: boolean;
}

/** The calls of the attempts of a run before this one that name their records, read as this one begins. */
export class CallsFoundDone {
  private left: CallToTell[];

  constructor(run: { orgId: string; runId: string }, options?: CallsOutOptions) {
    let noted: CallLeftOut[] = [];
    try {
      noted = callsLeftOf(run, options);
    } catch {
      // Its notes do not read: what waits for them says so, and this attempt goes on.
    }
    this.left = noted.flatMap((call) =>
      call.sent === undefined || call.sent.length === 0
        ? []
        : [{ call, untold: new Set(call.sent.map(({ id }) => keyOf(id))), found: false }],
    );
  }

  /** `ids` were as a call that `doing` them leaves them, before this attempt sent anything of them. */
  found(doing: CallDoing, objectApiName: string, ids: Iterable<string>): void {
    this.told(doing, objectApiName, ids, (one) => {
      one.found = true;
    });
  }

  /** The org refused `ids` of this attempt too: a call that names them does nothing to them either. */
  refused(doing: CallDoing, objectApiName: string, ids: Iterable<string>): void {
    this.told(doing, objectApiName, ids, () => undefined);
  }

  /** This attempt did it itself: whether the org ran the call before it is not known. */
  done(doing: CallDoing, objectApiName: string, ids: Iterable<string>): void {
    const over = new Set<CallToTell>();
    this.told(doing, objectApiName, ids, (one) => over.add(one));
    if (over.size > 0) this.left = this.left.filter((one) => !over.has(one));
  }

  /** Forget the calls found done: nothing waits for them any more. */
  forget(): void {
    this.left = this.left.filter(({ call, untold, found }) => {
      if (!found || untold.size > 0) return true;
      call.answered();
      return false;
    });
  }

  private told(
    doing: CallDoing,
    objectApiName: string,
    ids: Iterable<string>,
    say: (one: CallToTell) => void,
  ): void {
    const of = this.left.filter(
      ({ call }) => call.doing === doing && call.objectApiName === objectApiName,
    );
    if (of.length === 0) return;
    for (const id of ids) {
      for (const one of of) if (one.untold.delete(keyOf(id))) say(one);
    }
  }
}
