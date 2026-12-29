/**
 * What a clone asks of a sandbox marked Staging before it writes more than
 * 10,000 records there: Production Guard's question in the panel, which the
 * command line never put. `--max-total 200000 --accept-automation` filled a
 * full copy of production without a word that it was one.
 *
 * A rehearsal keeps nothing of what it sends, and is asked nothing, as in the
 * panel, whose own question of it counts its rows.
 */

import { RUN_CANCELLED } from '../../src/modules/forge/forgeAudit.js';
import type { ForgeRunGateErrorCode } from '../../src/modules/forge/ForgeRunGate.js';
import type { SecondCopyStopCode } from '../secondCopyAsk.js';
import {
  runStagingStop,
  stagedQuestion,
  stagingUnconfirmed,
  type StagingArgs,
  type StagingRunAsk,
} from '../stagingGate.js';

/**
 * Thrown from the write gate when Ctrl-C came while a question waited on the
 * terminal: nothing written, and the clone ends as one stopped before it
 * started.
 */
export class QuestionInterrupted extends Error {
  constructor() {
    super('interrupted at its question: the clone stopped before it wrote anything');
    this.name = 'QuestionInterrupted';
  }
}

/** The clone, as its gate knows it once its rows are counted. */
export interface StagedClone {
  args: StagingArgs & {
    target: string;
    json: boolean;
    yes: boolean;
    dryRun: boolean;
    rehearse: boolean;
  };
  /** The target's Organization Id, when it is known. */
  organizationId: string | undefined;
  /** The records it writes, at most. */
  rows: number;
  /** What it asks of the copies an earlier clone of the same records left (`SecondClone`): asked first. */
  again?: {
    refusals<Refusal extends { code: string; message: string }>(
      others: readonly Refusal[],
      stopped: AbortSignal,
    ): Promise<Array<Refusal | SecondCopyRefusal>>;
  };
}

/** The refusal of a clone that would copy records an earlier one copied. */
export interface SecondCopyRefusal {
  code: SecondCopyStopCode;
  message: string;
  stop?: undefined;
}

const askOf = ({ args, organizationId, rows }: StagedClone): StagingRunAsk => ({
  act: 'clone',
  target: args.target,
  organizationId: organizationId ?? '',
  deletes: 0,
  others: rows,
  ...(args.acceptStaging ? { acceptStaging: true } : {}),
});

/**
 * The refusals of a clone with this one after them, or its question put when
 * there are none.
 *
 * @param refusedFor - What the gate refuses it for already.
 * @param stopped - What a Ctrl-C aborts.
 * @param asksItself - Whether the clone puts a question of its own, which then
 *   says why ({@link stagedCloneQuestion}).
 * @throws {QuestionInterrupted} When a Ctrl-C came while the question waited.
 */
export async function withStagingRefusal<
  Refusal extends { code: ForgeRunGateErrorCode | string; message: string },
>(
  refusedFor: readonly Refusal[],
  clone: StagedClone,
  stopped: AbortSignal,
  asksItself = false,
): Promise<Array<Refusal | { code: ForgeRunGateErrorCode; message: string; stop?: undefined }>> {
  if (clone.args.rehearse) return [...refusedFor];
  const others = (await clone.again?.refusals(refusedFor, stopped)) ?? refusedFor;
  const stop = await runStagingStop(askOf(clone), {
    json: clone.args.json || clone.args.yes,
    dryRun: clone.args.dryRun,
    refused: others.length > 0 || asksItself,
    stopped,
  });
  if (stop?.code === RUN_CANCELLED) throw new QuestionInterrupted();
  return stop ? [...others, stop] : [...others];
}

/** The clone's own question, which says first that the target is marked Staging when it is asked for that too. */
export async function stagedCloneQuestion(clone: StagedClone, question: string): Promise<string> {
  return stagedQuestion(await stagingUnconfirmed(askOf(clone)), clone.args.target, question);
}
