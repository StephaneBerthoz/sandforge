/**
 * The REST calls that write an Autopilot run's records into its target, from
 * the panel and from the command line, and how a call the target's automation
 * refuses for a Salesforce limit goes again smaller.
 *
 * A trigger that runs a query per record passes the 100 a transaction allows
 * on a call of 200, and Salesforce rolls the whole call back: Autopilot sent
 * its 200 records once, and wrote none of an object such a trigger watched,
 * where a clone, a seed, a sync and a Frozen load of the same records write
 * them 50 at a time. A record of the call goes on its own first, then the
 * rest in calls half as large, the size kept for the rest of the run on that
 * object and kind of write (`sendSplittingOnLimits`). Every call more is paid
 * out of the run's allowance: half of what the target's daily API requests
 * leave past what its gate counted (`AutopilotRunOptions.splitAllowance`).
 */

import type { Connection } from 'jsforce';
import {
  limitCauseOf,
  recordWriteHeaders,
  sanitizeSoqlObjectName,
  type FrozenSmallerCalls,
} from '@sandforge/shared';
import {
  NO_STATUS_CODE,
  saveErrorDetail,
  toSaveOutcomes,
  type SaveErrorDetail,
  type SaveOutcome,
} from '../../core/common/existingRecordMatch.js';
import {
  GOVERNOR_LIMIT_ALONE,
  GOVERNOR_LIMIT_KEPT_WHOLE,
  allowedFor,
  limitCostOf,
  limitSplitting,
  notSplitNote,
  sendSplittingOnLimits,
  smallerCallsNote,
  type LimitSplitting,
} from '../../core/common/governorLimit.js';
import { refusedForWantOfAnAddress } from '../../core/common/emailRelations.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { TellsTime } from '../../core/common/orgClock.js';
import { conditionHeaders, type WriteCondition } from '../../core/common/updateUnlessChanged.js';
import { logger } from '../../logger.js';
import type { NotedCall } from '../sync/sessionCallsOut.js';

/** Sends records of one object in one call: one outcome per record, in order. */
export type SendRecords = (
  objectApiName: string,
  records: Record<string, unknown>[],
) => Promise<SaveOutcome[]>;

/** The same of an update, held to `condition` when given one: a record modified since is refused alone. */
export type UpdateUnderCondition = (
  ...sent: [...Parameters<SendRecords>, condition?: WriteCondition]
) => Promise<SaveOutcome[]>;

/** What a host keeps of the calls that write its run's records. */
export interface AutopilotWriteHooks {
  /** A call answered: one outcome per record of it. */
  answered?(op: 'insert' | 'update', objectApiName: string, outcomes: SaveOutcome[]): void;
  /** A call threw, before what it threw reaches the run. */
  threw?(error: unknown): void;
  /** Sends each call noted while it is out: a rewind of the org waits for one no answer came of. */
  noted: NotedCall;
}

/**
 * One call of an insert and one of an update of the target's records, as the
 * run sends them: at most 200 records each, which the caller sees to.
 *
 * @param target - The connection to the org written to.
 * @param hooks - What the host keeps of each call, and what notes it.
 */
export function autopilotWrites(
  target: Pick<Connection, 'sobject'> & Partial<Pick<Connection, 'soap'>>,
  hooks: AutopilotWriteHooks,
): { insert: SendRecords; update: UpdateUnderCondition } & TellsTime {
  const sent = async (
    op: 'insert' | 'update',
    objectApiName: string,
    rows: number,
    call: () => Promise<unknown>,
  ): Promise<SaveOutcome[]> => {
    let answer: unknown;
    try {
      answer = await hooks.noted({ doing: op, objectApiName, rows }, call);
    } catch (error: unknown) {
      hooks.threw?.(error);
      throw error;
    }
    // Each refusal with its status code, its fields and the records a
    // duplicate rule matched. Only the message used to be kept: a French
    // org's "valeur en double trouvée" reached the run with nothing that said
    // it was a duplicate, and nothing that said which record.
    const outcomes = toSaveOutcomes(answer, objectApiName);
    hooks.answered?.(op, objectApiName, outcomes);
    return outcomes;
  };
  return {
    insert: (objectApiName, records) => {
      const object = sanitizeSoqlObjectName(objectApiName);
      // Without the source's Id and jsforce's own envelope: Salesforce
      // refuses a create that carries them. The outcomes come back in the
      // order of `records`, which is how the run pairs each with the source
      // Id it maps.
      const cleaned = records.map((record) => {
        const copy = { ...record };
        delete copy['Id'];
        delete copy['attributes'];
        return copy;
      });
      // A copy writes rows that look like rows the target has, which is what
      // a duplicate rule exists to stop: see `duplicate-rules.ts`.
      return sent('insert', object, cleaned.length, () =>
        target.sobject(object).create(cleaned, { headers: recordWriteHeaders() }),
      );
    },
    update: (objectApiName, records, condition) => {
      const object = sanitizeSoqlObjectName(objectApiName);
      return sent('update', object, records.length, () =>
        target.sobject(object).update(records as Array<Record<string, unknown> & { Id: string }>, {
          headers: { ...recordWriteHeaders(), ...conditionHeaders(condition) },
        }),
      );
    },
    serverTime: async () => {
      if (!target.soap) throw new Error('This connection does not tell the time.');
      return (await target.soap.getServerTimestamp()).timestamp;
    },
  };
}

/** Standing in for a record the platform gave no result for. */
export const NO_RESULT_DETAIL: SaveErrorDetail = {
  statusCode: NO_STATUS_CODE,
  message: 'No result returned for the record',
  fields: [],
};

/**
 * Standing in for a record the run's stop came before: in no call, neither
 * written nor refused. Told by identity, never sent to the user.
 */
export const NEVER_SENT: SaveOutcome = Object.freeze({ id: '', success: false, errors: [] });

/** The outcomes up to the first record the stop came before. */
export function untilTheStop(outcomes: SaveOutcome[]): SaveOutcome[] {
  const cut = outcomes.indexOf(NEVER_SENT);
  return cut === -1 ? outcomes : outcomes.slice(0, cut);
}

/**
 * Send records, one outcome per record: a call that throws is every record of
 * it refused, with the message it threw.
 */
export async function refusedWhenItThrows(
  send: SendRecords,
  objectApiName: string,
  records: Record<string, unknown>[],
): Promise<SaveOutcome[]> {
  try {
    return await send(objectApiName, records);
  } catch (err) {
    const message = extractErrorMessage(err);
    return records.map(() => ({
      id: '',
      success: false,
      errors: [message],
      errorDetails: [saveErrorDetail(message)],
    }));
  }
}

/** Records of one object {@link AutopilotCalls} sends. */
export interface RecordsToSend {
  op: 'insert' | 'update';
  objectApiName: string;
  records: Record<string, unknown>[];
  /** The most a call holds: the run's batch size. */
  maxSize: number;
  /** Sends one call of them. */
  send: SendRecords;
  /** Waits out a pause between two calls, and says whether the run is stopped. */
  stopped: () => Promise<boolean>;
}

/**
 * The calls of one run: the sizes a limit of the target's automation called
 * for, per object and kind of write, and the smaller calls the run allows
 * itself, shared by everything it writes.
 */
export class AutopilotCalls {
  private readonly splitting: LimitSplitting;

  /** @param granted - The smaller calls the run's gate allows; the most a run takes when absent. */
  constructor(granted?: number) {
    this.splitting = limitSplitting(granted);
  }

  /**
   * Send records in calls of the size kept for the object, one outcome per
   * record, in order. A record the stop came before is {@link NEVER_SENT}; one
   * refused for a limit, or for another of its call, that waited to go in a
   * smaller one keeps the refusal.
   *
   * The first call that throws is thrown on, nothing being sent yet. One after
   * it has its records refused with what it threw: thrown on, it took with it
   * the answers of the calls before, whose records are in the target.
   */
  async send(rows: RecordsToSend): Promise<SaveOutcome[]> {
    const { records, objectApiName } = rows;
    const outcomes = Array.from<SaveOutcome | undefined>({ length: records.length });
    const refusedAtFirst = new Map<number, SaveOutcome>();
    let first = true;
    const { stopped } = await sendSplittingOnLimits<number, SaveOutcome>(
      records.map((_, index) => index),
      {
        key: { objectApiName, op: rows.op },
        sizes: this.splitting.sizes,
        allowance: this.splitting.allowance,
        maxSize: Math.max(1, rows.maxSize),
        beforeEachSend: async () => ((await rows.stopped()) ? 'stop' : undefined),
        send: async (part) => {
          const batch = part.map((index) => records[index]);
          if (!first) {
            return { answers: await refusedWhenItThrows(rows.send, objectApiName, batch) };
          }
          first = false;
          return { answers: await rows.send(objectApiName, batch) };
        },
        limited: (answer, index) => {
          if (!answer || answer.success || !answer.errorDetails) return undefined;
          const cause = limitCauseOf(answer.errorDetails.map((detail) => detail.message));
          if (cause) refusedAtFirst.set(index, answer);
          return cause;
        },
        refusedWithOthers: (answer, index) => {
          if (!answer || !refusedForWantOfAnAddress(objectApiName, answer.errors)) return false;
          refusedAtFirst.set(index, answer);
          return true;
        },
        settle: (part, answers, again) => {
          part.forEach((index, at) => {
            if (again.has(at)) return;
            outcomes[index] = answers[at] ?? {
              id: '',
              success: false,
              errors: [NO_RESULT_DETAIL.message],
              errorDetails: [NO_RESULT_DETAIL],
            };
          });
        },
        onFirstRefusal: (report) =>
          logger.warn(
            `[autopilot] ${report.objectApiName}: ` +
              `${report.automation ?? "the target's automation"} hit ` +
              `${report.limit ?? 'a Salesforce limit'} on a call of ${report.from}`,
          ),
      },
    );
    for (const index of stopped ? [...stopped.part, ...stopped.rest] : []) {
      outcomes[index] ??= refusedAtFirst.get(index);
    }
    return outcomes.map((outcome) => outcome ?? NEVER_SENT);
  }

  /**
   * What a limit of the target's automation cost the run, per object and kind
   * of write, in the order the first call of each was refused: which trigger
   * hit which limit on a call of how many, the size the records went at and
   * the calls more, those left refused once the allowance was spent, and, for
   * a record refused though sent on its own, what to fix. Empty when no limit
   * refused a call.
   */
  smallerCalls(): FrozenSmallerCalls[] {
    const { sizes, allowance } = this.splitting;
    return sizes.reports().flatMap((report) => {
      if (report.rows + report.alone + report.notSplit + report.keptWhole === 0) return [];
      const { objectApiName, op } = report;
      const notes = [smallerCallsNote(report)];
      if (report.notSplit > 0) {
        notes.push(notSplitNote(report.notSplit, allowedFor(allowance, { objectApiName, op })));
      }
      if (report.keptWhole > 0) notes.push(GOVERNOR_LIMIT_KEPT_WHOLE);
      else if (report.alone > 0) notes.push(GOVERNOR_LIMIT_ALONE);
      const cost = limitCostOf(this.splitting, { objectApiName, op });
      return [
        {
          objectApiName,
          write: op === 'update' ? 'update' : 'insert',
          notes,
          ...(cost ? { cost } : {}),
        },
      ];
    });
  }
}
