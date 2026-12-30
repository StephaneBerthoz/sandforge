/**
 * Sends the updates that give the relations a clone links the source's fields
 * they lack (`DirectRelations`), and the tasks of its emails (`EmailTasks`),
 * as the run's other updates go: again after a wait when the target could not
 * lock a record, in smaller calls when a limit of its automation refused them.
 * A call the network broke, its answer lost or not, went again before it
 * throws here (`UnreachedCalls`): nothing more goes after it.
 *
 * Sent once, a relation whose contact another transaction held was refused
 * whole, and the clone then left out a field the target had not refused.
 */

import { limitCauseOf } from '@sandforge/shared';
import type { RelationAnswer } from '../../../core/common/directRelations.js';
import type { SentAgainFor } from '../../../core/common/callsSentAgain.js';
import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import {
  allowedFor,
  limitNoteText,
  limitSplitting,
  sendSplittingOnLimits,
  type CallKey,
  type LimitSplitting,
} from '../../../core/common/governorLimit.js';
import { ACCOUNT_CONTACT_RELATION } from '../../../core/common/platformRecords.js';
import type { WriteCondition } from '../../../core/common/updateUnlessChanged.js';
import { sendLockedRowsAgain, withStillLockedNote } from '../../../core/engine/lockedRows.js';
import type { ForgeExecutorDeps, UpdateResult } from '../ForgeExecutor.js';
import type { LockedSends } from './lockedSends.js';
import { refusedForALock } from './UpdateResends.js';

/** The relations one update sends: the most a call of the REST API takes. */
export const RELATIONS_PER_UPDATE = 200;

/** Why the relations a cancel kept from going are not updated. */
const CANCELLED = 'the run was cancelled before it was updated';

/** What the updates of a run go through: its own, shared with its other writes. */
export interface RelationUpdatesThrough {
  /** The size its updates go at, the smaller calls it allows itself, and where those sent again are counted. */
  splitting?: LimitSplitting;
  /** Where the relations sent again for a record lock are counted. */
  lockedSends?: Pick<LockedSends, 'answered'>;
  /** Waits out the delay before relations the target could not lock go again. */
  wait?: (ms: number) => Promise<void>;
}

/** What the target answered some updates. */
export interface RelationsUpdated {
  /** The answer on each relation, in its place: none for one that never went, or whose answer was lost. */
  answers: Array<RelationAnswer | undefined>;
  /** Why some were not sent, or not answered: a cancel, or the words of the call that threw. */
  stoppedBy?: string;
}

/** An update of a relation: its id, and the fields it is given. */
type Sent = Record<string, unknown>;

/** The updates of relations of a run: see the module's header. */
export class RelationUpdates {
  private readonly splitting: LimitSplitting;
  private readonly key: CallKey;

  /** @param objectApiName - The object of the records updated: the relations of contacts by default. */
  constructor(
    private readonly through: RelationUpdatesThrough = {},
    private readonly objectApiName: string = ACCOUNT_CONTACT_RELATION,
  ) {
    this.splitting = through.splitting ?? limitSplitting();
    this.key = { objectApiName, op: 'update' };
  }

  /**
   * Send `records` to the target, and again those it could not lock a record
   * for, each whole.
   *
   * @param run.why - Why they go, when they were refused before.
   * @param run.stopped - Whether the run was cancelled, asked before each call.
   * @param run.condition - What each call is held to, those sent again too.
   */
  async send(
    update: NonNullable<ForgeExecutorDeps['updateRecords']>,
    targetOrgId: string,
    records: readonly Sent[],
    run: { why?: SentAgainFor; stopped: () => boolean; condition?: WriteCondition },
  ): Promise<RelationsUpdated> {
    let stoppedBy: string | undefined;
    const send = async (
      part: readonly Sent[],
      why: SentAgainFor | undefined,
    ): Promise<Array<UpdateResult | undefined>> => {
      const once = (): ReturnType<RelationUpdates['sendOnce']> =>
        this.sendOnce(
          (rows) => update(targetOrgId, this.objectApiName, rows, run.condition),
          part,
          run,
        );
      const { again } = this.splitting;
      const sent = await (why === undefined ? once() : again.during(why, once));
      stoppedBy = sent.stoppedBy;
      return sent.answers;
    };
    const { wait } = this.through;
    const { outcomes } = await sendLockedRowsAgain<UpdateResult | undefined>({
      outcomes: await send(records, run.why),
      locked: (answer) => answer !== undefined && !answer.success && refusedForALock(answer),
      written: (answer) => answer?.success === true,
      send: (at) =>
        send(
          at.map((index) => records[index]),
          'lock',
        ).then((answers) => {
          // Cut short, it leaves the others the refusal they had.
          const unanswered = answers.indexOf(undefined);
          return unanswered < 0 ? answers : answers.slice(0, unanswered);
        }),
      note: (answer, times) =>
        answer && {
          ...answer,
          errors: answer.errors.map((error) => withStillLockedNote(error, times)),
        },
      wait: async (ms) => {
        // Stopped by a call that threw, nothing more goes, and nothing is waited for.
        if (stoppedBy === undefined && !run.stopped()) await (wait ?? sleep)(ms);
      },
      stopped: () => {
        if (stoppedBy === undefined && run.stopped()) stoppedBy = CANCELLED;
        return stoppedBy !== undefined;
      },
    });
    return { answers: outcomes, ...(stoppedBy !== undefined ? { stoppedBy } : {}) };
  }

  /**
   * {@link send}, one answer a record: one that never went, or whose answer
   * was lost, is refused in the words of what stopped it.
   */
  async sendAll(
    update: NonNullable<ForgeExecutorDeps['updateRecords']>,
    targetOrgId: string,
    records: readonly Sent[],
    run: { stopped: () => boolean; condition?: WriteCondition },
  ): Promise<RelationAnswer[]> {
    const { answers, stoppedBy } = await this.send(update, targetOrgId, records, run);
    return answers.map(
      (answer) => answer ?? { success: false, errors: [stoppedBy ?? 'no answer came for it'] },
    );
  }

  /** Send `records` once, in the calls the target's limits take. */
  private async sendOnce(
    update: (rows: Sent[]) => Promise<UpdateResult[]>,
    records: readonly Sent[],
    run: { stopped: () => boolean },
  ): Promise<{ answers: Array<UpdateResult | undefined>; stoppedBy?: string }> {
    const { sizes, allowance, again: calls } = this.splitting;
    const answered = new Map<Sent, UpdateResult>();
    let stoppedBy: string | undefined;
    const stop = (why: string): 'stop' => {
      stoppedBy = why;
      return 'stop';
    };
    if (run.stopped()) return { answers: records.map(() => undefined), stoppedBy: CANCELLED };
    await sendSplittingOnLimits<Sent, UpdateResult>(records, {
      key: this.key,
      sizes,
      allowance,
      maxSize: RELATIONS_PER_UPDATE,
      beforeEachSend: () => (run.stopped() ? stop(CANCELLED) : undefined),
      send: async (part) => {
        calls.went();
        try {
          return { answers: await update([...part]) };
        } catch (err: unknown) {
          return stop(extractErrorMessage(err));
        }
      },
      limited: (answer) => (answer && !answer.success ? limitCauseOf(answer.errors) : undefined),
      settle: (part, answers, again, notes) => {
        part.forEach((record, index) => {
          const answer = answers[index];
          if (again.has(index) || !answer) return;
          const note = notes.get(index);
          const said =
            note === undefined
              ? answer.errors
              : [...answer.errors, limitNoteText(note, allowedFor(allowance, this.key), 'run')];
          answered.set(record, { ...answer, errors: said });
          this.count(record, answer);
        });
      },
    });
    return {
      answers: records.map((record) => answered.get(record)),
      ...(stoppedBy !== undefined ? { stoppedBy } : {}),
    };
  }

  /** Count what the target answered a relation, for the run's rows sent again for a lock. */
  private count(record: Sent, answer: UpdateResult): void {
    const said = answer.success ? 'written' : refusedForALock(answer) ? 'again' : 'refused';
    this.through.lockedSends?.answered(this.objectApiName, 'update', record['Id'], said);
  }
}

/** Wait `ms` milliseconds. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
