/**
 * Gives the records a run wrote as drafts the status each had in the source.
 *
 * An order, a contract past Draft goes in as a draft and takes its status
 * back once what it carries is written, in calls the target takes
 * (`StatusCalls`). One it does not take stays a draft: it is said with the
 * reason, and what gives it its status then.
 */

import type {
  ExecutionErrorSample,
  ExecutionObjectError,
  ForgeProgressEvent,
} from '../ForgeExecutor.js';
import { leftDraft } from './DraftStatuses.js';
import {
  StatusCalls,
  type StatusCallsInput,
  type StatusNotWritten,
  type StatusToWrite,
} from './StatusCalls.js';

/** A record written as a draft, by its id in the target, and the status it is owed. */
export type OwedStatus = StatusToWrite;

/** What the statuses are given back through. */
export interface StatusRestorerInput extends StatusCallsInput {
  /** Told of each status the target took back, as its call is answered. */
  onGiven?: (objectApiName: string, id: string) => void;
}

/** What giving the statuses of one object back came to. */
interface Tally {
  owed: number;
  failed: number;
  samples: ExecutionErrorSample[];
}

/** What gives a record its status once the run ended without it. */
function howItGetsIt({ status }: OwedStatus, { answerLost }: StatusNotWritten): string {
  return answerLost
    ? `The answer never came: it has this status, or is still a draft. Look at it in the target, ` +
        `and set its Status to ${status} if it is.`
    : 'It stays a draft. Once the target takes it, a retry, or the run that takes this one up, ' +
        `gives it this status back; so does setting its Status to ${status} in the target.`;
}

/** Gives statuses back, an object's in as many parts as its caller reads them, and says each object once. */
export class StatusRestorer {
  private readonly tallies = new Map<string, Tally>();
  private readonly calls: StatusCalls;

  constructor(private readonly input: StatusRestorerInput) {
    this.calls = new StatusCalls(input);
  }

  /** Give `owed` back to records of `objectApiName`. */
  async give(objectApiName: string, owed: readonly OwedStatus[]): Promise<void> {
    const tally = this.tallies.get(objectApiName) ?? { owed: 0, failed: 0, samples: [] };
    this.tallies.set(objectApiName, tally);
    tally.owed += owed.length;
    await this.calls.send(objectApiName, owed, (status, notWritten) => {
      if (notWritten) this.failed(objectApiName, tally, status, notWritten);
      else this.input.onGiven?.(objectApiName, status.id);
    });
  }

  /**
   * Give once more those no call brought to the target, then say what giving
   * each object's statuses back came to, and report those that stay drafts.
   */
  async finish(
    onProgress: (event: ForgeProgressEvent) => void,
    errors: ExecutionObjectError[],
  ): Promise<void> {
    await this.calls.sendAgain();
    for (const [objectApiName, { owed, failed, samples }] of this.tallies) {
      onProgress({
        objectName: objectApiName,
        status: failed > 0 ? 'error' : 'done',
        progress: 100,
        message:
          `Restored the status of ${owed - failed}/${owed} ` +
          `${objectApiName} records written as drafts`,
      });
      if (failed > 0) errors.push(leftDraft(objectApiName, failed, owed, samples));
    }
  }

  /** Count a status the target did not take back: its record stays a draft. */
  private failed(
    objectApiName: string,
    tally: Tally,
    owed: OwedStatus,
    notWritten: StatusNotWritten,
  ): void {
    tally.failed++;
    if (tally.samples.length < 3) {
      tally.samples.push({
        recordSummary: `${objectApiName} ${owed.id} Status=${owed.status}`,
        messages: [...notWritten.errors, howItGetsIt(owed, notWritten)],
      });
    }
  }
}
