/**
 * Sends the statuses a run writes on orders and contracts already in the
 * target: those it gives back at its end, and the draft it asks an activated
 * order to be again so that products can go in under it.
 *
 * A trigger that runs a query per record refused a call of 200 for a
 * Salesforce limit, a record another transaction had locked was refused once
 * and for all, and every order of the call stayed as it was. The statuses go
 * as the run's other writes do: again in smaller calls when a limit refused
 * them (`sendSplittingOnLimits`), again after a wait when the target could
 * not lock a record or never had the call (`UpdateResends`). One whose answer
 * was lost went again already, as the run's every update does
 * (`UnreachedCalls`): thrown here, no send of it had an answer.
 *
 * Each goes only where its record still has the status the run left on it
 * (`fillWhereLeft`): an order someone cancelled while the run wrote the
 * products of the others stays cancelled, and its caller is told.
 */

import type { ForgeExecutorDeps, UpdateResult } from '../ForgeExecutor.js';
import { limitCauseOf } from '@sandforge/shared';
import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import {
  fillWhereLeft,
  type OrgToFill,
  type RowToFill,
} from '../../../core/common/fillWhereLeft.js';
import {
  allowedFor,
  limitNoteText,
  sendSplittingOnLimits,
  type CallKey,
  type LimitNote,
  type LimitSplitting,
} from '../../../core/common/governorLimit.js';
import { whatTheWriteLeft } from '../../../core/common/thrownWrite.js';
import {
  CHANGED_EACH_TIME_SENT,
  type WriteCondition,
} from '../../../core/common/updateUnlessChanged.js';
import { WRITE_API_MAX_BATCH } from './BatchWriter.js';
import type { LockedRowAnswer, LockedSends } from './lockedSends.js';
import { UPDATE_SENDS, UpdateResends, refusedForALock } from './UpdateResends.js';

/** A record of the target, and the status to write on it. */
export interface StatusToWrite {
  readonly id: string;
  readonly status: string;
}

/** What holds the statuses to what their records have right before a call. */
export interface StatusesWhereLeft {
  readonly org: OrgToFill;
  /** The status the run left on the record `id`, which it writes over; undefined when it cannot tell. */
  readonly leftAs: (objectApiName: string, id: string) => Promise<string | undefined>;
}

/** What the statuses are sent through. */
export interface StatusCallsInput {
  update: NonNullable<ForgeExecutorDeps['updateRecords']>;
  targetOrgId: string;
  /** The size each object's updates go at and the smaller calls the run allows itself: the run's. */
  splitting: LimitSplitting;
  /** Whether the run was cancelled: a call refused or never received is not sent again at once then. */
  stopped?: () => boolean;
  /** Waits out the delay before statuses the target could not take yet go again. */
  wait?: (ms: number) => Promise<void>;
  /** Whether no call of the run reaches the target any more: see {@link UpdateResends}. */
  targetGone?: () => boolean;
  /** Told of the statuses of each call right before it goes: what a run killed during it gave. */
  sending?: (objectApiName: string, statuses: readonly StatusToWrite[]) => void;
  /** Where the statuses sent again for a record lock are counted: the run's own. */
  lockedSends?: LockedSends;
  /** The target, looked at right before each call. Absent, the statuses go over whatever it holds. */
  whereLeft?: StatusesWhereLeft;
}

/** Why a status was not written, as far as the run knows. */
export interface StatusNotWritten {
  readonly errors: readonly string[];
  /** The answer to its call never came: the target may hold it all the same. */
  readonly answerLost?: true;
  /** Someone gave the record another status since: it stays. */
  readonly leftAsSet?: true;
  /** The target did not say, for this reason, what status the record has: it was sent nothing. */
  readonly unread?: string;
}

/** Told what became of each status sent, once: written when it is given no reason why not. */
export type SettleStatus<T extends StatusToWrite> = (
  status: T,
  notWritten: StatusNotWritten | undefined,
) => void;

/** The status calls of a run. */
export class StatusCalls {
  private readonly resends: UpdateResends;
  /** Those no call brought to a target that was there before: see {@link StatusCalls.sendAgain}. */
  private aside: Array<{ send: () => Promise<void>; leave: () => void }> = [];

  constructor(private readonly input: StatusCallsInput) {
    this.resends = new UpdateResends(input.wait, input.targetGone, input.splitting.again);
  }

  /** Write `statuses` on records of `objectApiName`, those cut off from the target kept aside. */
  async send<T extends StatusToWrite>(
    objectApiName: string,
    statuses: readonly T[],
    settle: SettleStatus<T>,
  ): Promise<void> {
    // Sent to a target already gone, they are the call that sees whether it
    // is back: it is not, and nothing more is sent.
    const keptAside: T[] | undefined = this.input.targetGone?.() === true ? undefined : [];
    await this.sendNow(objectApiName, statuses, settle, keptAside);
    if (keptAside === undefined || keptAside.length === 0) return;
    this.aside.push({
      send: () => this.sendNow(objectApiName, keptAside, settle, undefined),
      leave: () => keptAside.forEach((status) => settle(status, { errors: [] })),
    });
  }

  /**
   * Send once more the statuses no call brought to the target, those after
   * them having gone. A network gone for a quarter of a minute left the first
   * 200 orders drafts, and gave the others their status.
   *
   * @param stopped - Whether to send no more of them, asked before each call:
   *   those left are settled as never written. Without it they all go, as the
   *   statuses a cancelled run gives back do.
   */
  async sendAgain(stopped?: () => boolean): Promise<void> {
    for (const { send, leave } of this.aside.splice(0, this.aside.length)) {
      if (stopped?.()) leave();
      else await send();
    }
  }

  /** @param unreached - Takes the statuses of the calls that never arrived; without it, they have failed. */
  private async sendNow<T extends StatusToWrite>(
    objectApiName: string,
    statuses: readonly T[],
    settle: SettleStatus<T>,
    unreached: T[] | undefined,
  ): Promise<void> {
    /** The refusal each status waiting to be sent again had: what it fails with on a cancel. */
    const refusals = new Map<T, readonly string[]>();
    await this.resends.send(objectApiName, statuses, UPDATE_SENDS, async (part, again, sent) => {
      if (sent > 0 && this.input.stopped?.() === true) {
        for (const status of part) settle(status, { errors: refusals.get(status) ?? [] });
        return;
      }
      await this.sendOnce(objectApiName, part, settle, (status, errors, arrived) => {
        if (again) {
          refusals.set(status, errors);
          again.push(status);
          return true;
        }
        if (arrived || !unreached) return false;
        unreached.push(status);
        return true;
      });
    });
  }

  /**
   * Send `statuses` once, in calls the target's limits take.
   *
   * @param later - Takes a status the target may still take, with why it did
   *   not and whether its call arrived: whether it is sent again.
   */
  private async sendOnce<T extends StatusToWrite>(
    objectApiName: string,
    statuses: readonly T[],
    settle: SettleStatus<T>,
    later: (status: T, errors: readonly string[], arrived: boolean) => boolean,
  ): Promise<void> {
    const { update, targetOrgId, splitting } = this.input;
    const key: CallKey = { objectApiName, op: 'update' };
    /** Those of the call under way that threw, or that were not sent, and why. */
    const threw = new Map<T, unknown>();
    const notSent = new Map<T, Pick<StatusNotWritten, 'leftAsSet' | 'unread'>>();
    await sendSplittingOnLimits<T, UpdateResult>(statuses, {
      key,
      sizes: splitting.sizes,
      allowance: splitting.allowance,
      maxSize: WRITE_API_MAX_BATCH.rest,
      send: async (part) => {
        threw.clear();
        notSent.clear();
        const of = new Map<RowToFill, T>(
          part.map((status) => [{ Id: status.id, Status: status.status }, status]),
        );
        const send = (
          rows: readonly RowToFill[],
          condition?: WriteCondition,
        ): Promise<UpdateResult[]> => {
          this.input.sending?.(
            objectApiName,
            rows.flatMap((row) => of.get(row) ?? []),
          );
          splitting.again.went();
          return condition
            ? update(targetOrgId, objectApiName, [...rows], condition)
            : update(targetOrgId, objectApiName, [...rows]);
        };
        return { answers: await this.whereLeft(objectApiName, of, send, threw, notSent) };
      },
      limited: (answer) => (answer && !answer.success ? limitCauseOf(answer.errors) : undefined),
      settle: (part, answers, again, notes) => {
        part.forEach((status, index) => {
          const why = notSent.get(status);
          if (why) {
            // Never sent, it may go again as one no call brought to the target.
            if (why.unread !== undefined && later(status, [why.unread], false)) return;
            settle(status, { errors: [], ...why });
            return;
          }
          if (threw.has(status)) {
            const error = threw.get(status);
            const left = whatTheWriteLeft(error);
            const errors = [extractErrorMessage(error)];
            if (left === 'not-received' && later(status, errors, false)) return;
            settle(status, {
              errors,
              ...(left === 'may-have-written' ? { answerLost: true as const } : {}),
            });
            return;
          }
          if (again.has(index)) return;
          const result = answers[index];
          const count = (answer: LockedRowAnswer): void =>
            this.input.lockedSends?.answered(objectApiName, 'update', status, answer);
          if (result?.success) {
            count('written');
            settle(status, undefined);
            return;
          }
          const locked = result !== undefined && refusedForALock(result);
          if (locked && later(status, result.errors, true)) {
            count('again');
            return;
          }
          count(locked ? 'locked' : 'refused');
          settle(status, {
            errors: [
              ...(result?.errors ?? ['No result returned for the status update']),
              ...this.noted(key, notes.get(index)),
            ],
            ...(result?.afterALostAnswer ? { answerLost: true as const } : {}),
          });
        });
      },
    });
  }

  /**
   * Send one call of statuses, each only where its record still has the one
   * the run left on it, and answer each.
   *
   * @param threw - Takes those whose call threw, and what it threw.
   * @param notSent - Takes those that were not sent, and why.
   */
  private async whereLeft<T extends StatusToWrite>(
    objectApiName: string,
    of: ReadonlyMap<RowToFill, T>,
    send: (rows: readonly RowToFill[], condition?: WriteCondition) => Promise<UpdateResult[]>,
    threw: Map<T, unknown>,
    notSent: Map<T, Pick<StatusNotWritten, 'leftAsSet' | 'unread'>>,
  ): Promise<Array<UpdateResult | undefined>> {
    const { whereLeft } = this.input;
    if (!whereLeft) {
      try {
        return await send([...of.keys()]);
      } catch (error) {
        for (const status of of.values()) threw.set(status, error);
        return [];
      }
    }
    const left = new Map<RowToFill, string>();
    for (const [row, status] of of) {
      const as = await whereLeft.leftAs(objectApiName, status.id);
      if (as === undefined) {
        notSent.set(status, { unread: `its ${objectApiName} statuses could not be read` });
      } else left.set(row, as);
    }
    const came = await fillWhereLeft({
      objectApiName,
      rows: [...left.keys()],
      org: whereLeft.org,
      send,
      asLeft: (held, _field, row) => held === left.get(row),
      kept: (row) => {
        const status = of.get(row);
        if (status) notSent.set(status, { leftAsSet: true });
      },
    });
    return [...of].map(([row, status]) => {
      const answer = came.get(row);
      if (answer === undefined) return undefined;
      if ('answer' in answer) return answer.answer;
      // Someone gave it that very status, or another: `notSent` says which.
      if ('theirs' in answer) return { id: status.id, success: true, errors: [] };
      if ('failed' in answer) threw.set(status, answer.failed);
      else {
        notSent.set(status, {
          unread: 'unread' in answer ? extractErrorMessage(answer.unread) : CHANGED_EACH_TIME_SENT,
        });
      }
      return undefined;
    });
  }

  /** Why a status refused for a limit was not sent smaller, after the org's words. */
  private noted(key: CallKey, note: LimitNote | undefined): string[] {
    return note === undefined
      ? []
      : [limitNoteText(note, allowedFor(this.input.splitting.allowance, key), 'run')];
  }
}
