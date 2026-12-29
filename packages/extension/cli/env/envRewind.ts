/**
 * Rewinding an org to one of its environment's checkpoints, by the checkpoint
 * script's own rewind (`sandforge-checkpoint rewind --json`):
 *
 * - **`reset`**, to the checkpoint taken after the last apply: what tests
 *   created, changed and deleted since is taken back, whoever made it, and
 *   the environment's records are back as applied, with their Ids. The state
 *   stays as it is: it names the same runs, and their records are in the org
 *   again. The pool pattern: one org per suite, reset between two suites.
 * - **`destroy --rewind`**, to the checkpoint taken before the first apply:
 *   the org as it was before the environment, everyone's work since taken
 *   back with it, not only the environment's records. On a dedicated CI org,
 *   the whole destroy; on a shared sandbox, the wrong one, and its question
 *   names who last changed what. A checkpoint holds no user's activation,
 *   freeze or access: once it ended 0, each users resource is taken back by
 *   its own removal, as destroy takes it last; then every resource of the
 *   state is destroyed and the environment's checkpoints are deleted.
 *
 * Neither makes records again with new Ids (`--accept-recreate`): the state
 * would name Ids the org no longer holds. A record the recycle bin no longer
 * gives back is left, and named by the rewind.
 *
 * With `--yes` in a CI step nobody reads the preview, which names who last
 * changed what: on a sandbox or a Developer Edition, a testers' org, the
 * rewind refuses to take back the work of people who changed records of the
 * checkpoint's objects in the hour before it (`--refuse-when-active`), as a
 * pipeline's Rewind step does, unless `--accept-people-at-work` or the
 * file's `checkpoint.reset.refuseWhenActive: false`. A scratch org is a
 * job's own: it is held so only when the file says it. The rewind writes at
 * most `checkpoint.reset.maxRecords` records.
 *
 * Without `--yes`, the rewind is one run too, held at its question: what it
 * read of the org is said, the alias asked, and it goes on from what it read.
 * What the org gained while the question waited is left, and named.
 *
 * Each holds the environment lock of the org, as an apply does, so a reset
 * never runs under an apply's steps. The rewind's own exit code is the
 * command's: 0, 1 refused, 3 records still differ, 4 someone changed records
 * during it, or the stop's.
 */

import type {
  EnvCheckpointStep,
  EnvCheckpointStepResult,
  EnvRewindResult,
  EnvState,
  EnvStepResult,
} from '@sandforge/shared';
import { runToItsQuestion, type HeldRun } from '../askedByCaller.js';
import { DONE_EXIT, FAILED_EXIT, PARTIAL_EXIT, worstExit } from '../exitCodes.js';
import { extractErrorMessage } from '../../src/core/common/extractErrorMessage.js';
import { ERASED_LIFTED_BY } from '../../src/modules/checkpoint/dataChangeMarks.js';
import { stagingWords } from '../../src/modules/checkpoint/stagingQuestion.js';
import { commandOf, typedWord } from '../invocation.js';
import { onStopSignal, stopCutNothingLine, stopExitCode, type StopSignal } from '../stopSignals.js';
import { isStopCode, removeResource, usersStepLines, type EnvStepDeps } from './envApply.js';
import {
  CHECKPOINT_SCRIPT,
  changedByWords,
  checkpointRewindLine,
  checkpointsOfState,
  deleteEnvCheckpoint,
  envCheckpointStoreOf,
  rewindPreviewOf,
  rewindRanOf,
  rewindUndoOf,
  undoLine,
  withCheckpoint,
  type RewindPreview,
} from './envCheckpoints.js';
import type { EnvFileResolved } from './envFile.js';
import { forgetWhatResetsGaveBack, keepWhatResetGaveBack } from './envGivenBack.js';
import {
  STATE_MOVED,
  lockRefusal,
  stateRefusal,
  type EnvRefusal,
  type EnvTarget,
} from './envGuards.js';
import { refusedLine } from '../runRefused.js';
import { acquireEnvLock } from './envLock.js';
import { liveResources } from './envPlan.js';
import { EnvStateError } from './envState.js';
import { wentThrough } from './envStop.js';

/** What a rewind of the environment is given. */
export interface EnvRewindInput {
  verb: 'reset' | 'destroy';
  resolved: EnvFileResolved;
  target: EnvTarget;
  /** The state as the command read it; undefined when there was none. */
  state: EnvState | undefined;
  /** Rewind although the org runs automation as records are written back: the line's. */
  acceptAutomation: boolean;
  /**
   * Rewind although the org delivers the emails what still runs sends, or
   * would not say whether it does: the line's. Not given, not accepted;
   * never `acceptAutomation`.
   */
  acceptEmails?: boolean;
  /** Rewind although undo could not bring back some records it deletes: the line's. */
  acceptNoUndo: boolean;
  /**
   * Rewind although what it deletes takes along records of objects a user
   * without View All Data and Modify All Data is not proven to see: the line's.
   */
  acceptUnseen: boolean;
  /**
   * Rewind although people other than its user changed records of the
   * checkpoint's objects in the hour before: the line's. Not given, not accepted.
   */
  acceptPeopleAtWork?: boolean;
  /**
   * Rewind a sandbox marked Staging, which may hold real data: the line's, or
   * the alias typed under the question that says it. Not given, not accepted.
   */
  acceptStaging?: boolean;
}

/** What a rewind is held to: whether people at work refuse it, and the most records it writes. */
export interface EnvRewindBounds {
  refuseWhenActive: boolean;
  maxRecords?: number;
}

/**
 * What a verb's rewind is held to, before its preview is read: refused while
 * people are at work on a sandbox or a Developer Edition unless the line or
 * the file lifts it, on a scratch org only when the file asks it; and the
 * file's most records.
 */
export function rewindBoundsOf(
  input: Pick<EnvRewindInput, 'resolved' | 'target' | 'acceptPeopleAtWork'>,
): EnvRewindBounds {
  const reset = input.resolved.checked.file.checkpoint?.reset;
  const refuseWhenActive =
    input.acceptPeopleAtWork !== true &&
    (reset?.refuseWhenActive ?? input.target.kind !== 'scratch');
  return {
    refuseWhenActive,
    ...(reset?.maxRecords !== undefined ? { maxRecords: reset.maxRecords } : {}),
  };
}

/** How the checkpoint script ends a rewind refused for the people at work, by its own flag. */
const PEOPLE_ACTIVE_WORDS =
  'Rewind refused; rewind once they are done, or without --refuse-when-active.';

/** How it ends one refused past its --max-records. */
const TOO_MANY_WORDS =
  'Rewind refused; read its preview (--dry-run), then give a --max-records that holds it.';

/** How it ends one whose checkpoint predates an erasure, by the panel and its own flag. */
const ERASED_WORDS = `Rewind refused; ${ERASED_LIFTED_BY}.`;

/** What its preview says a rewind does of the person erased, and the flag it names. */
const ERASED_NOTE_WORDS = '; a rewind brings them back, and is refused without --accept-erased';

/** The flags its preview names that `sandforge env` does not take: named with the command that does. */
const CHECKPOINT_FLAGS = /(?:rewind )?(--accept-unmask|--accept-outside)/g;

/**
 * A line the checkpoint script says as the rewind or its preview runs,
 * relayed: held back when it refuses the rewind for its bounds in the
 * script's words, which this command says itself in the environment's
 * (`envRewindRefusal`); a flag `sandforge env` does not take, named with the
 * command that takes it; every other line as it came. Relayed, a reset
 * refused for the people at work said first "or without
 * --refuse-when-active", a flag `sandforge env` does not take, then the same
 * refusal again in its own words.
 */
export function rewindRelayLine(line: string): string | undefined {
  if ([PEOPLE_ACTIVE_WORDS, TOO_MANY_WORDS, ERASED_WORDS].some((words) => line.includes(words))) {
    return undefined;
  }
  return line
    .replace(ERASED_NOTE_WORDS, '; a rewind to it would bring them back')
    .replace(CHECKPOINT_FLAGS, `${commandOf('checkpoint')} rewind $1`);
}

/** The checkpoint a verb rewinds to, where, and the file whose environment it is of. */
export type RewindPlace = Pick<EnvRewindInput, 'target' | 'resolved'> & {
  checkpoint: string;
  journalDir: string;
};

/**
 * What a replace writes in again of a person erased from the org alone, and
 * the way out: a clone copies what its source still holds, a load what its
 * dataset does. Nothing of a file that has neither.
 */
function copiedAgainWords(resources: Readonly<Record<string, { kind: string }>>): string {
  const from = (kind: string, what: string): string[] => {
    const names = Object.keys(resources).filter((name) => resources[name]?.kind === kind);
    return names.length > 0 ? [`${what} of ${names.join(', ')} (${kind})`] : [];
  };
  const all = [...from('forge', 'the source'), ...from('frozen', 'the dataset')];
  return all.length === 0
    ? ''
    : `. Replacing a resource copies again what it is filled from: ${all.join(', ')}. Take the ` +
        'person out there first, or leave them out of the resource, or they come back';
}

/**
 * A refusal of the rewind in the environment's words: the line's flag and the
 * file's key lift its bounds, where the checkpoint script names its own
 * flags. One whose checkpoint predates an erasure is lifted by none here: an
 * apply that writes takes a checkpoint after the erasure, a destroy without
 * `--rewind` needs none, and who means it rewinds by hand. Any other refusal
 * as it came.
 */
export function envRewindRefusal(
  verb: EnvRewindInput['verb'],
  refusal: { code: string; message: string },
  bounds: EnvRewindBounds,
  at: RewindPlace,
): { code: string; message: string } {
  const name = verb === 'reset' ? 'reset' : 'destroy --rewind';
  if (refusal.code === 'REWIND_PREDATES_ERASURE') {
    const byHand =
      `${commandOf('checkpoint')} rewind --org ${typedWord(at.target.alias)} --checkpoint ` +
      `${at.checkpoint} --store ${typedWord(envCheckpointStoreOf(at.journalDir))} --accept-erased`;
    const way =
      verb === 'reset'
        ? 'Apply again with --replace and one of its resources, and once more if that ends in ' +
          'exit 3, then reset: an apply that writes takes a checkpoint after the erasure, one ' +
          'that writes nothing keeps the one from before' +
          copiedAgainWords(at.resolved.checked.file.resources)
        : 'destroy without --rewind takes back what the environment wrote and brings back no one';
    return {
      ...refusal,
      message: refusal.message.replace(
        ERASED_WORDS,
        `${name} refused: it may bring back the person erased. ${way}. To rewind it all the ` +
          `same, rewind by hand (${byHand}).`,
      ),
    };
  }
  if (refusal.code === 'PEOPLE_ACTIVE') {
    return {
      ...refusal,
      message: refusal.message.replace(
        PEOPLE_ACTIVE_WORDS,
        `${name} refused; ${name} once they are done, or give --accept-people-at-work, or ` +
          'checkpoint.reset.refuseWhenActive: false in the file.',
      ),
    };
  }
  if (refusal.code === 'TOO_MANY_TO_REWIND' && bounds.maxRecords !== undefined) {
    return {
      ...refusal,
      message: refusal.message
        .replace(
          `past --max-records ${bounds.maxRecords}`,
          `past checkpoint.reset.maxRecords, ${bounds.maxRecords}`,
        )
        .replace(
          TOO_MANY_WORDS,
          `${name} refused; read what it takes back, said above, then raise ` +
            'checkpoint.reset.maxRecords in the file.',
        ),
    };
  }
  return refusal;
}

/** The step of the checkpoint each verb rewinds to. */
const STEP_OF: Readonly<Record<EnvRewindInput['verb'], EnvCheckpointStep>> = {
  reset: 'after',
  destroy: 'before',
};

/** The checkpoint a verb rewinds to, as the state names it. */
export function rewindTargetOf(
  verb: EnvRewindInput['verb'],
  state: Pick<EnvState, 'checkpoints'> | undefined,
): { step: EnvCheckpointStep; checkpoint: string } | undefined {
  const step = STEP_OF[verb];
  const checkpoint = state?.checkpoints?.[step];
  return checkpoint !== undefined ? { step, checkpoint } : undefined;
}

/**
 * Why a verb may not rewind the org, before anything of it is read: no state
 * on this machine, no checkpoint of the step the verb rewinds to, or — for a
 * reset — a resource the last apply did not leave applied, which the
 * checkpoint before it no longer holds as the state names it.
 */
export function rewindRefusalOf(
  input: Pick<EnvRewindInput, 'verb' | 'resolved' | 'target' | 'state'>,
): EnvRefusal | undefined {
  const env = input.resolved.checked.file.name;
  const { alias } = input.target;
  const refused = (message: string): EnvRefusal => ({
    code: 'NO_CHECKPOINT',
    message: `${message} Nothing was written.`,
    exit: 1,
  });
  const verb = input.verb === 'reset' ? 'reset' : 'destroy --rewind';
  const state = input.state;
  if (state === undefined) {
    return refused(
      `This machine keeps no state of ${env} on ${alias}: ${verb} rewinds the org to a ` +
        'checkpoint its state names. Restore the journal directory of the apply, or apply first.',
    );
  }
  if (rewindTargetOf(input.verb, state) === undefined) {
    return refused(
      input.verb === 'reset'
        ? `The state of ${env} on ${alias} names no checkpoint taken after an apply: the file ` +
            'asks none (checkpoint.after), or the last apply did not take it. Apply with ' +
            'checkpoint.after in the file, then reset.'
        : `The state of ${env} on ${alias} names no checkpoint taken before its first apply: ` +
            'the file asked none (checkpoint.before: true) when it was first applied. destroy ' +
            'without --rewind takes back what the environment wrote.',
    );
  }
  // The checkpoint before the first apply holds, in clear, the values a
  // masking wrote over since: rewound to, the org would get them back.
  const masks = Object.entries(state.resources).filter(([, resource]) => resource.kind === 'mask');
  if (input.verb === 'destroy' && masks.length > 0) {
    return {
      code: 'MASKED',
      message:
        `The state of ${env} on ${alias} names mask resources (${masks.map(([name]) => name).join(', ')}): ` +
        'the checkpoint taken before the first apply holds the values they wrote over, and a ' +
        'rewind to it would put them back into the org. destroy never unmasks: destroy without ' +
        '--rewind takes back what the environment wrote, and leaves its maskings as they are. ' +
        'Nothing was written.',
      exit: 1,
    };
  }
  if (input.verb === 'reset') {
    const unwhole = Object.entries(state.resources).filter(
      ([, resource]) => resource.status !== 'applied' && resource.status !== 'destroyed',
    );
    if (unwhole.length > 0) {
      return refused(
        `${unwhole.map(([name, resource]) => `${name} is ${resource.status}`).join(', ')}: the ` +
          'last apply did not end whole, and the checkpoint taken after the apply before it no ' +
          'longer holds the environment the state names. Apply again, then reset.',
      );
    }
  }
  return undefined;
}

/** What a rewind's step reads and writes with. */
type RewindDeps = Pick<
  EnvStepDeps,
  'runner' | 'store' | 'locksDir' | 'journalDir' | 'say' | 'onStop' | 'lockOptions'
>;

/** A rewind held at its question: what it read of the org, and the run that waits for the answer. */
export interface AskedRewind {
  preview: RewindPreview;
  held: HeldRun;
}

/**
 * Run the rewind up to its question: what it deletes, gives back and brings
 * back, and who last changed it, which the question names. It has written
 * nothing yet, and goes on from there once answered (`rewindEnvironment`);
 * who does not answer it drops it.
 */
export async function previewEnvRewind(
  deps: Pick<RewindDeps, 'runner' | 'journalDir' | 'say'>,
  input: EnvRewindInput,
  signal: AbortSignal,
): Promise<AskedRewind | { refusal: string }> {
  const to = rewindTargetOf(input.verb, input.state);
  if (to === undefined) return { refusal: 'no checkpoint to rewind to' };
  deps.say(`checkpoint ${to.checkpoint}: reading what a rewind to it would do`);
  const bounds = rewindBoundsOf(input);
  const held = await runToItsQuestion(
    deps.runner,
    CHECKPOINT_SCRIPT,
    checkpointRewindLine({
      org: input.target.alias,
      store: envCheckpointStoreOf(deps.journalDir),
      checkpoint: to.checkpoint,
      asks: true,
      acceptAutomation: input.acceptAutomation,
      acceptEmails: input.acceptEmails,
      acceptNoUndo: input.acceptNoUndo,
      acceptUnseen: input.acceptUnseen,
      // The question says the mark, and the alias typed there answers it: on that
      // word alone the run held here goes on, having written nothing before.
      acceptStaging: true,
      ...bounds,
    }),
    signal,
    { relayLine: rewindRelayLine },
  );
  if (!('found' in held)) {
    const ended = rewindPreviewOf(held);
    return 'differs' in ended ? { refusal: 'the rewind ended without asking' } : ended;
  }
  const preview = rewindPreviewOf({
    code: DONE_EXIT,
    stdout: JSON.stringify(held.found),
    stderr: '',
  });
  if (!('differs' in preview)) {
    await held.drop();
    return preview;
  }
  // Its own refusal and its bounds' are said before the question, in the file's words.
  const at = { ...input, checkpoint: to.checkpoint, journalDir: deps.journalDir };
  const { refusal, bounded } = preview;
  return {
    preview: {
      ...preview,
      ...(refusal !== undefined
        ? { refusal: envRewindRefusal(input.verb, refusal, bounds, at) }
        : {}),
      ...(bounded !== undefined
        ? { bounded: envRewindRefusal(input.verb, bounded, bounds, at) }
        : {}),
    },
    held,
  };
}

const count = (n: number): string => n.toLocaleString('en-US');

/** The question a reset or a destroy --rewind asks before it writes: the alias, typed. */
export function rewindQuestionOf(
  input: Pick<EnvRewindInput, 'verb' | 'resolved' | 'target'>,
  preview: RewindPreview,
): string {
  const { alias } = input.target;
  const what =
    `it deletes ${count(preview.toDelete)} record(s) created since, gives ` +
    `${count(preview.toGiveBack)} their values back and brings ${count(preview.toBringBack)} ` +
    'back from the recycle bin — whoever made these changes' +
    (changedByWords(preview.lastChangedBy) !== ''
      ? `, last changed by ${changedByWords(preview.lastChangedBy)}`
      : '');
  const staging = preview.staging === true ? `${stagingWords(alias)} ` : '';
  return input.verb === 'reset'
    ? `${staging}Type ${alias} to reset it to '${preview.checkpoint.name}', as ` +
        `${input.resolved.checked.file.name} was applied: ${what}:`
    : `${staging}Type ${alias} to rewind it to before ${input.resolved.checked.file.name} was first ` +
        `applied: ${what}; the environment's checkpoints are then deleted, and this is not ` +
        'undone:';
}

/**
 * A destroyed state: every resource taken back, every run of it said taken
 * back whole; but a users resource, which only its own removal takes back.
 */
function destroyedWhole(state: EnvState): EnvState {
  return {
    ...state,
    resources: Object.fromEntries(
      Object.entries(state.resources).map(([name, resource]) => [
        name,
        resource.kind === 'users'
          ? resource
          : {
              ...resource,
              status: 'destroyed' as const,
              runs: resource.runs.map((run) => ({ ...run, takenBack: true as const })),
            },
      ]),
    ),
  };
}

/**
 * Take back each users resource the state holds, by its own removal, its
 * last run named: what it activated, unfroze and gave is put back. A
 * checkpoint holds none of it, so a rewind gave none back. A removal
 * refused, failed or stopped stops there, as a destroy does.
 */
async function takeBackUsers(
  deps: RewindDeps,
  state: EnvState,
  input: Pick<EnvRewindInput, 'resolved' | 'target' | 'acceptAutomation'>,
  signal: AbortSignal,
): Promise<{ state: EnvState; steps: EnvStepResult[]; code: number }> {
  let current = state;
  const steps: EnvStepResult[] = [];
  const codes: number[] = [DONE_EXIT];
  for (const [name, resource] of liveResources(state)) {
    if (resource.kind !== 'users') continue;
    const ended = await removeResource(
      deps,
      current,
      {
        resource: name,
        action: 'delete',
        target: input.target,
        includeChanged: false,
        sweep: false,
        acceptAutomation:
          input.acceptAutomation ||
          input.resolved.checked.file.resources[name]?.accept?.automation === true,
        ends: { whole: 'destroyed', left: 'partial' },
      },
      signal,
    );
    current = ended.state;
    steps.push(...ended.steps);
    if (isStopCode(ended.code)) return { state: current, steps, code: ended.code };
    codes.push(ended.code);
    if (ended.code !== DONE_EXIT && ended.code !== PARTIAL_EXIT) break;
  }
  return { state: current, steps, code: worstExit(codes) };
}

/** What a rewind of the environment came to, and the exit code it ends with. */
export interface EnvRewindOutcome {
  result: EnvRewindResult;
  exitCode: number;
}

/**
 * Rewind the org to the environment's checkpoint the verb names: see the
 * module's comment. Refused before the rewind — another apply, destroy or
 * reset of the org holds its lock, the state moved since it was read — it
 * writes nothing and ends 1.
 *
 * @param asked - The rewind held at its question, answered yes: it goes on
 *   from what it read. None with `--yes`, whose rewind asks nothing.
 */
export async function rewindEnvironment(
  deps: RewindDeps,
  input: EnvRewindInput,
  asked?: AskedRewind,
): Promise<EnvRewindOutcome> {
  const { target, resolved, verb } = input;
  const env = resolved.checked.file.name;
  const to = rewindTargetOf(verb, input.state);
  const preview = asked?.preview;
  const held = rewindBoundsOf(input);
  const base = {
    env,
    org: { organizationId: target.organizationId, kind: target.kind, alias: target.alias },
    verb,
    checkpoint: {
      step: STEP_OF[verb],
      id: to?.checkpoint ?? '',
      ...(preview !== undefined
        ? {
            name: preview.checkpoint.name,
            takenAt: new Date(preview.checkpoint.takenAt).toISOString(),
          }
        : {}),
    },
    ...(preview !== undefined
      ? {
          preview: {
            toDelete: preview.toDelete,
            toGiveBack: preview.toGiveBack,
            toBringBack: preview.toBringBack,
            lastChangedBy: preview.lastChangedBy,
          },
        }
      : {}),
    held,
  };
  const refused = (refusal: string, serial: number, code: string): EnvRewindOutcome => ({
    result: {
      ...base,
      exitCode: FAILED_EXIT,
      status: 'failure',
      undo: { offered: false, why: 'nothing was rewound' },
      refusal,
      refusalCodes: [code],
      state: { serial },
    },
    exitCode: FAILED_EXIT,
  });
  // The command refuses these before it reads the org: met here, it is a caller's mistake.
  const before = rewindRefusalOf(input);
  if (before !== undefined || to === undefined || input.state === undefined) {
    throw new Error(before?.message ?? 'There is no checkpoint to rewind to.');
  }
  const state = input.state;

  const taken = acquireEnvLock(
    deps.locksDir,
    target.organizationId,
    { operation: verb, env, alias: target.alias },
    deps.lockOptions,
  );
  if ('busy' in taken) {
    const busy = lockRefusal(taken.busy);
    return refused(busy.message, state.serial, busy.code);
  }
  const stop = new AbortController();
  let stoppedBy: StopSignal | undefined;
  const release = (deps.onStop ?? onStopSignal)((signal) => {
    stoppedBy = signal;
    deps.say(
      `\nstopped by ${signal}: the rewind stops before its next call to the org, and leaves its ` +
        'journal: run this again to take it up',
    );
    stop.abort();
  });
  try {
    let current: EnvState;
    try {
      const read = await deps.store.read(target.organizationId, env);
      if (read === undefined || read.serial !== state.serial || read.lineage !== state.lineage) {
        return refused(
          `The state of ${env} on ${target.alias} changed since it was read (another apply, ` +
            'destroy or reset ran, or a cache put back another state). Nothing was written: run ' +
            'this again.',
          read?.serial ?? state.serial,
          STATE_MOVED,
        );
      }
      current = read;
    } catch (err: unknown) {
      if (err instanceof EnvStateError) {
        return refused(err.message, state.serial, stateRefusal(err).code);
      }
      throw err;
    }

    deps.say(
      `${verb === 'reset' ? 'reset' : 'destroy --rewind'}: rewinding ${target.alias} to checkpoint ${to.checkpoint}`,
    );
    const run =
      asked !== undefined
        ? await asked.held.goOn(target.alias, stop.signal)
        : await deps.runner(
            CHECKPOINT_SCRIPT,
            checkpointRewindLine({
              org: target.alias,
              store: envCheckpointStoreOf(deps.journalDir),
              checkpoint: to.checkpoint,
              asks: false,
              acceptAutomation: input.acceptAutomation,
              acceptEmails: input.acceptEmails,
              acceptNoUndo: input.acceptNoUndo,
              acceptUnseen: input.acceptUnseen,
              acceptStaging: input.acceptStaging,
              ...held,
            }),
            stop.signal,
            { relayLine: rewindRelayLine },
          );
    const ran = rewindRanOf(run);
    // A destroy that follows takes them as the environment's, as they were.
    if (verb === 'reset') {
      await keepWhatResetGaveBack(deps, current, to.checkpoint, ran.answer).catch(
        (err: unknown) => {
          deps.say(
            `the state could not keep which records the reset gave back ` +
              `(${extractErrorMessage(err)}): a destroy keeps them as changed since the apply, ` +
              'unless --include-changed',
          );
        },
      );
    }
    // A rewind that went through is no rewind the stop cut: ended on the
    // signal's code, a destroy that had put the org back kept its environment
    // as applied, and a reset a CI job had done read as stopped part way.
    let cut = stoppedBy !== undefined && (!wentThrough(ran.exitCode) || ran.status === 'cancelled');
    const ended = (work: number): number =>
      stoppedBy !== undefined && cut ? stopExitCode(stoppedBy) : work;
    let exitCode = ended(ran.exitCode);
    let status: EnvRewindResult['status'] = cut ? 'cancelled' : ran.status;

    // The org is back before the first apply: nothing of the environment is
    // left in it, and its checkpoints hold the org's values in clear.
    const deleted: EnvCheckpointStepResult[] = [];
    const steps: EnvStepResult[] = [];
    if (verb === 'destroy' && exitCode === DONE_EXIT) {
      const usersEnd = await takeBackUsers(deps, current, input, stop.signal);
      current = usersEnd.state;
      steps.push(...usersEnd.steps);
      current = await deps.store.update(current, destroyedWhole);
      if (usersEnd.code !== DONE_EXIT) {
        // The rewind wrote: a removal refused or failed after it leaves the
        // destroy partial, and the next destroy takes the users back.
        cut = stoppedBy !== undefined && !wentThrough(usersEnd.code);
        exitCode = ended(isStopCode(usersEnd.code) ? usersEnd.code : PARTIAL_EXIT);
        status = isStopCode(exitCode) ? 'cancelled' : 'partial';
      }
    }
    if (verb === 'destroy' && exitCode === DONE_EXIT) {
      for (const { step, checkpoint } of checkpointsOfState(current)) {
        const gone = await deleteEnvCheckpoint(
          deps,
          {
            org: { alias: target.alias, kind: target.kind },
            checkpoint,
            why: 'the environment it was taken of is taken back',
          },
          stop.signal,
        );
        deleted.push(gone);
        cut ||= stoppedBy !== undefined && gone.exitCode !== DONE_EXIT;
        if (gone.exitCode === DONE_EXIT) {
          current = await deps.store.update(current, (s) => withCheckpoint(s, step, undefined));
        }
      }
      await forgetWhatResetsGaveBack(deps.store, {
        organizationId: current.org.organizationId,
        env: current.env,
      });
      // Records all back, its checkpoints left on this machine: the next destroy deletes them.
      exitCode = ended(exitCode);
      if (cut) status = 'cancelled';
      const withUsers = steps.length > 0 ? ', each user put back as it was' : '';
      deps.say(
        `every record of ${env} is taken back from ${target.alias}, with what anyone changed ` +
          `since its first apply${withUsers}: the state keeps it as destroyed, and the next ` +
          'apply creates it again',
      );
    } else if (steps.length > 0) {
      // Refused for what the org runs, a destroy without the acceptance is refused again.
      const destroy = steps.some(refusedForAutomation) ? 'destroy --accept-automation' : 'destroy';
      deps.say(
        `${env} is rewound on ${target.alias}, but its users are not all put back: the state ` +
          `keeps them, and ${destroy} takes them back`,
      );
    }
    if (stoppedBy !== undefined && !cut) {
      deps.say(stopCutNothingLine(verb === 'reset' ? 'the reset' : 'the destroy'));
    }
    const undo = rewindUndoOf(
      {
        verb,
        alias: target.alias,
        checkpoint: to.checkpoint,
        journalDir: deps.journalDir,
        deleted: deleted.length > 0 && deleted.every((d) => d.exitCode === DONE_EXIT),
      },
      ran,
    );
    const refusal =
      ran.refusal === undefined
        ? undefined
        : ran.refusal.code === 'RECREATE'
          ? `${ran.refusal.message} ${verb === 'reset' ? 'reset' : 'destroy --rewind'} never ` +
            'makes records again with new Ids, which the state would no longer name: rewind with ' +
            'sandforge checkpoint itself, then apply again.'
          : envRewindRefusal(verb, ran.refusal, held, {
              target,
              resolved,
              checkpoint: to.checkpoint,
              journalDir: deps.journalDir,
            }).message;
    return {
      result: {
        ...base,
        exitCode,
        status,
        ...(ran.answer !== undefined ? { answer: ran.answer } : {}),
        ...(steps.length > 0 ? { steps } : {}),
        undo,
        ...(refusal !== undefined && ran.refusal !== undefined
          ? { refusal: refusal.slice(0, 8_000), refusalCodes: [ran.refusal.code] }
          : {}),
        ...(deleted.length > 0 ? { deleted } : {}),
        state: { serial: current.serial },
      },
      exitCode,
    };
  } finally {
    release();
    taken.lock.release();
  }
}

/**
 * Whether a users removal was refused for what the org runs as its users are
 * put back: refused before its first write, it said so on its refused line.
 */
function refusedForAutomation(step: EnvStepResult): boolean {
  return (
    step.refusal?.startsWith(refusedLine({ code: 'AUTOMATION_NOT_ACCEPTED', message: '' })) === true
  );
}

/** The lines a reset or a destroy --rewind ends with. */
export function rewindResultLines(result: EnvRewindResult): string[] {
  const verb = result.verb === 'reset' ? 'reset' : 'destroy --rewind';
  const lines: string[] = [''];
  const answer = result.answer as
    | {
        deleted?: { done: number };
        givenBack?: { done: number };
        broughtBack?: { done: number };
        residual?: Array<{ count: number }>;
        writtenOver?: Array<{ count: number }>;
      }
    | undefined;
  if (answer?.deleted !== undefined) {
    const differing = (answer.residual ?? []).reduce((sum, r) => sum + r.count, 0);
    const over = (answer.writtenOver ?? []).reduce((sum, r) => sum + r.count, 0);
    lines.push(
      `  rewind to ${result.checkpoint.id}: exit ${result.exitCode}, ${result.status}  ` +
        `${count(answer.deleted.done)} deleted, ${count(answer.givenBack?.done ?? 0)} given ` +
        `back, ${count(answer.broughtBack?.done ?? 0)} brought back` +
        (differing > 0 ? `, ${count(differing)} still differ` : '') +
        (over > 0 ? `, ${count(over)} changed as it wrote them, maybe written over` : ''),
    );
    // Named by the rewind's own lines. Nothing differs, and yet the state is
    // kept: what to look at, then what ends it.
    if (result.status === 'unstable' && over > 0 && differing === 0) {
      lines.push(
        `  look at the ${count(over)} record(s) said above to be maybe written over in their field ` +
          `history, then run ${verb} again: with nothing changed since, it finds nothing left to ` +
          `rewind, ${result.verb === 'reset' ? 'and ends 0' : 'ends 0, and the state keeps the environment as destroyed'}`,
      );
    }
  }
  for (const step of result.steps ?? []) lines.push(...usersStepLines(step));
  for (const step of result.deleted ?? []) {
    lines.push(
      step.exitCode === DONE_EXIT
        ? `  checkpoint ${step.checkpoint ?? ''} deleted`
        : `  checkpoint ${step.checkpoint ?? ''} kept: ${step.refusal ?? ''}`,
    );
  }
  // Its refusal on its line, its code named, as an apply's and a destroy's.
  const code = result.refusalCodes?.[0];
  if (result.refusal !== undefined) {
    lines.push(
      code !== undefined
        ? refusedLine({ code, message: result.refusal })
        : `${verb} refused: ${result.refusal}`,
    );
  }
  lines.push(undoLine(result.undo));
  lines.push(`${verb}: ${result.status}; state serial ${result.state.serial}`);
  return lines;
}
