/**
 * Gives the records a run wrote as drafts the status each had in the source.
 *
 * An order, a contract past Draft goes in as a draft and takes its status
 * back once what it carries is written. The calls that gave them back went
 * out at 200 records whatever the target answered: a trigger that runs a
 * query per record refused each of them for a Salesforce limit, a record
 * another transaction had locked was refused once and for all, and every
 * order of the call stayed a draft, with its items under it. They now go as
 * the run's other writes do: again in smaller calls when a limit refused them
 * (`sendSplittingOnLimits`), again after a wait when the target could not
 * lock a record or never had the call (`UpdateResends`).
 */

import type {
  ExecutionErrorSample,
  ExecutionObjectError,
  ForgeExecutorDeps,
  ForgeProgressEvent,
  UpdateResult,
} from '../ForgeExecutor.js';
import { limitCauseOf } from '@sandforge/shared';
import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import {
  allowedFor,
  limitNoteText,
  sendSplittingOnLimits,
  type CallKey,
  type LimitNote,
  type LimitSplitting,
} from '../../../core/common/governorLimit.js';
import { whatTheWriteLeft } from '../../../core/common/thrownWrite.js';
import { WRITE_API_MAX_BATCH } from './BatchWriter.js';
import { leftDraft } from './DraftStatuses.js';
import { UPDATE_SENDS, UpdateResends, refusedForALock } from './UpdateResends.js';

/** A record written as a draft, by its id in the target, and the status it is owed. */
export interface OwedStatus {
  readonly id: string;
  readonly status: string;
}

/** What the statuses are given back through. */
export interface StatusRestorerInput {
  update: NonNullable<ForgeExecutorDeps['updateRecords']>;
  targetOrgId: string;
  /** The size each object's updates go at and the smaller calls the run allows itself: the run's. */
  splitting: LimitSplitting;
  /** Whether the run was cancelled: nothing is sent again then. */
  stopped?: () => boolean;
  /** Told of each status the target took back, as its call is answered. */
  onGiven?: (objectApiName: string, id: string) => void;
  /** Waits out the delay before statuses the target could not take yet go again. */
  wait?: (ms: number) => Promise<void>;
  /** Whether no call of the run reaches the target any more: see {@link UpdateResends}. */
  targetGone?: () => boolean;
}

/** What giving the statuses of one object back came to. */
interface Tally {
  owed: number;
  failed: number;
  samples: ExecutionErrorSample[];
}

/** Gives statuses back, an object's in as many parts as its caller reads them, and says each object once. */
export class StatusRestorer {
  private readonly tallies = new Map<string, Tally>();
  private readonly resends: UpdateResends;

  constructor(private readonly input: StatusRestorerInput) {
    this.resends = new UpdateResends(input.wait, input.targetGone);
  }

  /** Give `owed` back to records of `objectApiName`. */
  async give(objectApiName: string, owed: readonly OwedStatus[]): Promise<void> {
    const tally = this.tallies.get(objectApiName) ?? { owed: 0, failed: 0, samples: [] };
    this.tallies.set(objectApiName, tally);
    tally.owed += owed.length;
    /** The refusal each status waiting to be sent again had: what it fails with on a cancel. */
    const refusals = new Map<OwedStatus, readonly string[]>();
    await this.resends.send(objectApiName, owed, UPDATE_SENDS, async (statuses, again, sent) => {
      if (sent > 0 && this.input.stopped?.() === true) {
        for (const status of statuses) {
          this.failed(objectApiName, tally, status, refusals.get(status) ?? []);
        }
        return;
      }
      await this.send(objectApiName, tally, statuses, (status, errors) => {
        if (!again) return false;
        refusals.set(status, errors);
        again.push(status);
        return true;
      });
    });
  }

  /** Say what giving each object's statuses back came to, and report those that stay drafts. */
  finish(onProgress: (event: ForgeProgressEvent) => void, errors: ExecutionObjectError[]): void {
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

  /**
   * Send `statuses` once, in calls the target's limits take.
   *
   * @param later - Takes a status the target may still take, with why it did
   *   not: whether it is sent again.
   */
  private async send(
    objectApiName: string,
    tally: Tally,
    statuses: readonly OwedStatus[],
    later: (status: OwedStatus, errors: readonly string[]) => boolean,
  ): Promise<void> {
    const { update, targetOrgId, splitting, onGiven } = this.input;
    const key: CallKey = { objectApiName, op: 'update' };
    let threw: { error: unknown } | undefined;
    await sendSplittingOnLimits<OwedStatus, UpdateResult>(statuses, {
      key,
      sizes: splitting.sizes,
      allowance: splitting.allowance,
      maxSize: WRITE_API_MAX_BATCH.rest,
      send: async (part) => {
        const rows = part.map(({ id, status }) => ({ Id: id, Status: status }));
        try {
          return { answers: await update(targetOrgId, objectApiName, rows) };
        } catch (error) {
          threw = { error };
          return { answers: [] };
        }
      },
      limited: (answer) => (answer && !answer.success ? limitCauseOf(answer.errors) : undefined),
      settle: (part, answers, again, notes) => {
        const thrown = threw;
        threw = undefined;
        part.forEach((status, index) => {
          if (thrown) {
            const errors = [extractErrorMessage(thrown.error)];
            const unreached = whatTheWriteLeft(thrown.error) === 'not-received';
            if (!unreached || !later(status, errors)) {
              this.failed(objectApiName, tally, status, errors);
            }
            return;
          }
          if (again.has(index)) return;
          const result = answers[index];
          if (result?.success) {
            onGiven?.(objectApiName, status.id);
            return;
          }
          if (result && refusedForALock(result) && later(status, result.errors)) return;
          this.failed(objectApiName, tally, status, [
            ...(result?.errors ?? ['No result returned for the status update']),
            ...this.noted(key, notes.get(index)),
          ]);
        });
      },
    });
  }

  /** Why a status refused for a limit was not sent smaller, after the org's words. */
  private noted(key: CallKey, note: LimitNote | undefined): string[] {
    return note === undefined
      ? []
      : [limitNoteText(note, allowedFor(this.input.splitting.allowance, key), 'run')];
  }

  /** Count a status the target did not take back: its record stays a draft. */
  private failed(
    objectApiName: string,
    tally: Tally,
    { id, status }: OwedStatus,
    messages: readonly string[],
  ): void {
    tally.failed++;
    if (tally.samples.length < 3) {
      tally.samples.push({
        recordSummary: `${objectApiName} ${id} Status=${status}`,
        messages: [...messages],
      });
    }
  }
}
