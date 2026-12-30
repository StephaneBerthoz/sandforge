/**
 * Applying a plan: each resource's step run by its own script, in the order
 * the plan's dependencies give, its outcome kept in the state before the
 * next one starts.
 *
 * The environment writes nothing to the org itself. A step spawns the script
 * that does the work — `sandforge-seed` with the template the file converts
 * into, under a run id of the environment's making; `sandforge-clone` with
 * the template a forge resource converts into, held to its dry run's count
 * and writing its summary as it goes — and every guard, gate and run file of
 * the script holds as it holds on a terminal.
 *
 * Write-ahead: before a script is spawned, its resource goes to `applying`
 * (or `destroying`) in the state, with the run's rank, id and the time on the
 * org's clock, written and renamed over before the spawn. A process killed
 * anywhere leaves a state that names the run, and the seed's run file names
 * what it wrote, the clone's summary what it created: the next plan replaces
 * the resource from it.
 *
 * A forge run that ended is verified (`--verify`): what it created is read
 * back from the target, and its lookups checked on a sample against the
 * source. A masking is verified when its resource asks it (`verify: true`):
 * the records it masked read again by Id against its snapshot, a value left
 * or a record not read making it partial. Records not there, or lookups that do not hold, make it partial;
 * readings that never agree make it unstable, which stops the apply. A
 * frozen run is a load held to its dry run's count, in the sas the state
 * keeps for its resource, and judged by the verification the load chains
 * after it: an object it FAILED makes it partial. A frozen resource's
 * replace is one run, a reload, whose purge takes back what the loads before
 * it created, or refuses before anything is written.
 *
 * A users resource runs first and is taken back last: its run converges from
 * the one before it (`--replaces`), which it then holds, and its removal is
 * of its last run alone. A replay is held to its dry run's count, and its
 * replace replays again, whose purge takes back the replays before it.
 *
 * A seed resource whose relations draw their parents from another
 * resource's records is handed their ids as its run begins, read from what
 * that resource's last run keeps: run first in the same apply, its records
 * are the ones it has just created.
 *
 * The order: what is taken back first — every `delete`, and the removal half
 * of every `replace` — each resource before those it depended on when it was
 * applied; then every `create` and the run half of every `replace`, each
 * after what it depends on. The removal keeps a record while records that
 * stay hang from it, so the forward order would keep every parent.
 *
 * How a step ends decides what the apply does next:
 *
 * | The script exits                         | The resource           | The apply                      |
 * |------------------------------------------|------------------------|--------------------------------|
 * | 0, having created what its dry run counted | `applied`            | goes on                        |
 * | 0 short of it, or 3: records refused     | `partial`              | goes on, but not with what depends on it |
 * | 1 or 2                                   | `failed`               | stops                          |
 * | 4, or a verification that never agreed   | `partial`              | stops                          |
 * | 129, 130, 143                            | stays `applying`       | stops; the next apply replaces it |
 *
 * Each resource it did not run is named, with why, in its answer's `skipped`
 * and its lines: what it depends on was not whole, or the apply stopped
 * before it, at the step it names.
 *
 * The apply exits with the worst of its steps (`worstExit`), but 1 only when
 * it wrote nothing: once a step wrote, the org holds part of the environment
 * and the state names it, which is partial (3). An apply whose plan holds
 * nothing to do writes nothing, to the org or the state: applied twice, the
 * second writes nothing and leaves the state's serial where it was.
 *
 * The checkpoints the plan lists (`envCheckpoints.ts`) frame the steps: the
 * one before the first write is taken before the first step, and a take that
 * does not end 0 stops the apply there, nothing written; the one after is
 * taken once every step ended 0, its id kept in the state. Once an apply
 * wrote, the checkpoint the last apply left no longer holds the environment
 * as applied, and is deleted, whether the new one is taken or not: a reset
 * to it would take back what this apply wrote and leave the state naming it.
 */

import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  usersApplyAnswerSchema,
  usersPlanAnswerSchema,
  usersRemoveAnswerSchema,
  type EnvAction,
  type EnvActionKind,
  type EnvCheckpointStepResult,
  type EnvPlan,
  type EnvResourceState,
  type EnvResourceStatus,
  type EnvRun,
  type EnvRunResult,
  type EnvState,
  type EnvStepObject,
  type EnvStepResult,
  type EnvStepVerification,
  type UsersChange,
} from '@sandforge/shared';
import type { LinkedLockOptions } from '../../src/modules/checkpoint/linkedLock.js';
import { organizationKey } from '../../src/modules/checkpoint/OrgCheckpointStore.js';
import { SEED_RUNS_DIR } from '../../src/modules/seed/SeedRunCreations.js';
import { ACCEPT_OTHER_MASKING_FLAG } from '../dataOpsAutomationCli.js';
import { DONE_EXIT, FAILED_EXIT, PARTIAL_EXIT, UNSTABLE_EXIT, worstExit } from '../exitCodes.js';
import type { CommandRunner } from '../scriptRunner.js';
import { STOP_SIGNALS, onStopSignal, stopExitCode, type StopSignal } from '../stopSignals.js';
import { keptForThoseThatStay } from '../removal/keptWords.js';
import { notVisibleWhy } from '../removal/removalCounts.js';
import { platformCopiesWords, tookAlongLines } from '../removal/sweepCli.js';
import { inPartWords, recordsInPart } from '../../src/modules/dataops/maskedInPart.js';
import { neverChangedShort, notAllowedShort } from '../../src/modules/dataops/neverChangedWords.js';
import {
  deleteEnvCheckpoint,
  envCheckpointStoreOf,
  takeEnvCheckpoint,
  takeSettingsOf,
  withCheckpoint,
} from './envCheckpoints.js';
import type { EnvFileResolved, EnvFileResource } from './envFile.js';
import { withWhatResetsGaveBack } from './envGivenBack.js';
import {
  checkpointActRefusal,
  lockRefusal,
  STATE_MOVED,
  stateRefusal,
  type EnvTarget,
} from './envGuards.js';
import {
  applyLineOf,
  dryRunCountOf,
  payloadOf,
  readRemovalOf,
  removalObjectsOf,
  removeLineOf,
  replacesInOneRun,
  type EnvKindScript,
  type EnvRemovalAnswer,
} from './envKinds.js';
import { acquireEnvLock, checkpointLockRefusal, type EnvLockOperation } from './envLock.js';
import { keptByOption, keptRegardlessWords, recordsOf } from './keptRegardless.js';
import { leftByApply, modesOfRuns, runsInLess, wholeDestroyLine } from './envModeLeft.js';
import { leftPartWayLines } from './leftPartWay.js';
import {
  dryRunTotalOf,
  liveResources,
  planDrifts,
  refusalsOfRun,
  removalOrder,
  type EnvDryRun,
} from './envPlan.js';
import { nothingToDoLines } from './envPlanVerdict.js';
import { CHOOSE_VALUE } from '../picklistsRewritten.js';
import { refusedLine } from '../runRefused.js';
import { CHECKPOINT_REFUSED } from '../../src/modules/forge/ForgeRunGate.js';
import {
  EnvStateError,
  envRunIdOf,
  newEnvState,
  nextRunNumber,
  removalStarted,
  runStarted,
  runSummaryPathOf,
  runTakenBack,
  runTemplatePathOf,
  stepEnded,
  withOrgHost,
  type EnvStore,
} from './envState.js';
import { verbExit, wentThrough } from './envStop.js';
import { StepAnswerError, reasonLineOf, type EnvRunCount } from './kinds/common.js';
import {
  FORGE_SCRIPT,
  forgeRootsPlanFileOf,
  forgeRunCount,
  forgeVerifyLine,
  readForgeRun,
  readForgeVerify,
  verificationBesidesOf,
  verificationShortOf,
} from './kinds/forge.js';
import { forgeFieldLines } from './kinds/forgeFieldsLeftOut.js';
import { withJobsStillWriting } from './kinds/forgeJobsUnderway.js';
import { relationsWritten, withRelationsGivenBack } from './kinds/forgeRelations.js';
import {
  FROZEN_SCRIPT,
  frozenNoteLines,
  frozenRunCount,
  frozenSasOf,
  frozenVerdictShortOf,
  readFrozenRun,
  reloadDeleted,
  reloadPurgedWhole,
  resourceOfSas,
} from './kinds/frozen.js';
import {
  forgetMaskStore,
  maskForgottenLine,
  maskForgottenReason,
  maskRunCount,
  maskStoreOf,
  maskVerifiedShort,
  readMaskRun,
  shownMaskAnswer,
  type MaskRunCount,
  type MaskStoreForgotten,
} from './kinds/mask.js';
import { loadNoteLines } from './kinds/loadNotes.js';
import {
  REPLAY_SCRIPT,
  readReplayRun,
  replayOfSummaryFile,
  replayPurgedWhole,
  replayRunCount,
  type ReplayOfRun,
} from './kinds/replay.js';
import {
  SEED_SCRIPT,
  readSeedRun,
  readSeedVerify,
  seedNoteLines,
  seedRunCount,
  seedVerificationShortOf,
  seedVerifyLine,
} from './kinds/seed.js';
import {
  USERS_SCRIPT,
  changeWords,
  readUsersApply,
  isRefusal,
  usersOfRows,
  usersRunCount,
  usersRunNumberOf,
  type UsersRemovalAnswer,
} from './kinds/users.js';
import { drawnOf } from './envReferences.js';
import { commandOf } from '../invocation.js';
import { withoutRecordIds } from '../relayedLines.js';

/** What a step runs with, beside its line: the product's own, or a test's. */
export interface EnvStepDeps {
  /** Runs a script of `cli/` with the arguments after its name. */
  runner: CommandRunner;
  store: EnvStore;
  /** Where the environment locks and the checkpoint locks are. */
  locksDir: string;
  /** The folder `SANDFORGE_JOURNAL_DIR` names, where the seed keeps its run files and the clone its journals. */
  journalDir: string;
  /** Now, as the org stamps a write: the state's spans are on its clock. */
  orgNow: () => Promise<string>;
  /** A line for whoever reads: stderr with `--json`. */
  say: (line: string) => void;
  /** This SandForge's version, which a new state records. */
  sandforgeVersion: string;
  /** Hears the stop signals; the process's own unless a test gives another. */
  onStop?: (stop: (signal: StopSignal) => void) => () => void;
  /** The checks a lock makes of its holder; a test gives its own. */
  lockOptions?: LinkedLockOptions;
}

/** What an apply or a destroy came to, and the exit code it ends with. */
export interface EnvRunOutcome {
  result: EnvRunResult;
  exitCode: number;
}

/** Whether `code` is the exit code of a run a stop signal stopped. */
export function isStopCode(code: number): boolean {
  return STOP_SIGNALS.some((signal) => stopExitCode(signal) === code);
}

/** Where the run of each kind keeps what it did, in the words of {@link stoppedRunWords}. */
const KEPT_BY_ITS_RUN = {
  forge: 'summary what it created',
  frozen: 'sas what it loaded',
  replay: 'payload the checkpoint it replays',
  seed: 'run file what it wrote',
} as const satisfies Partial<Record<EnvAction['kind'], string>>;

/** What a run stopped part way left, and what the next apply does of it. */
export function stoppedRunWords(kind: EnvAction['kind']): string {
  if (kind === 'mask') {
    return (
      'its masking was stopped; the state keeps it applying, and its store the snapshot it ' +
      'took first: apply again masks what its condition selects'
    );
  }
  if (kind === 'users') {
    return (
      'its run was stopped; the state keeps it applying, and the run file of sandforge users ' +
      'what it changed: apply again converges from it'
    );
  }
  return (
    `its run was stopped; the state keeps it applying, and its ${KEPT_BY_ITS_RUN[kind]}: ` +
    'apply again deletes what the run created in the org and runs it whole'
  );
}

/** The folder of a state, the state's org and environment named. */
interface Where {
  organizationId: string;
  env: string;
}

/**
 * What refused or failed a step, in its script's own words: what its `--json`
 * answer says, where it says it; else, for a step that ended neither done,
 * partial, unstable nor stopped, the last line it said on stderr that says
 * why. A script refused before its first write prints no run on stdout,
 * only its refusal (`isRefusedSummary`): live, a forge run its gate refused —
 * `The run would write 6 records, more than --max-total 5` — left the apply's
 * `--json` with its exit code alone, and the reason on the clone's stderr.
 *
 * Each record Id in it is said as a count, as the lines relayed live say it
 * (`withoutRecordIds`): the answer reaches a pipeline's log and an agent.
 */
function stepRefusalOf(
  code: number,
  answered: string | undefined,
  stderr: string,
): string | undefined {
  const ended =
    code === DONE_EXIT || code === PARTIAL_EXIT || code === UNSTABLE_EXIT || isStopCode(code);
  const said = answered ?? (ended ? undefined : reasonLineOf(stderr));
  return said !== undefined && said !== '' ? withoutRecordIds(said).slice(0, 4_000) : undefined;
}

/** A removal's answer, per object, as a step names it. */
export function removalObjects(answer: EnvRemovalAnswer | undefined): EnvStepObject[] {
  const objects = removalObjectsOf(answer).map((object) => {
    const redated = object.keptRedated ?? 0;
    const during = object.keptChangedDuring ?? 0;
    const changed = object.keptChanged - redated - during;
    const reasons = [
      changed > 0 ? `${changed} changed since the run, kept` : '',
      during > 0 ? `${during} changed by someone else while the run was still writing, kept` : '',
      redated > 0
        ? `${redated} dated anew since the run, kept: whether someone changed them cannot be told`
        : '',
      object.redatedByAutomation
        ? `${object.redatedByAutomation.count} someone else was the last to change, read as the ` +
          "target's automation's, and not kept for it: that user had changed nearly all the run " +
          'wrote, or nearly all of one object as it wrote it'
        : '',
      object.takenUnderKept
        ? `${object.takenUnderKept.count} the run wrote under those went all the same (${object.takenUnderKept.objects.join(', ')})`
        : '',
      keptForThoseThatStay(object),
      object.refused > 0 ? `${object.refused} refused` : '',
      (object.notVisible ?? 0) > 0
        ? `${object.notVisible} not visible to the user (${notVisibleWhy(object)})`
        : '',
      (object.notReached ?? 0) > 0 ? `${object.notReached} not reached` : '',
      object.alreadyGone > 0 ? `${object.alreadyGone} gone already` : '',
      (object.acceptedGone ?? 0) > 0
        ? `${object.acceptedGone} found nowhere, settled as gone at your word`
        : '',
      platformCopiesWords(object).trim(),
      ...tookAlongLines(object).map((line) => line.trim()),
      object.takenUnderOtherParts
        ? `${object.takenUnderOtherParts.count} of them hung from record(s) of another part of ` +
          `the run changed since it (${object.takenUnderOtherParts.objects.join(', ')})`
        : '',
      object.filesLeft
        ? `${object.filesLeft.count} file(s) attached to them stay, as the run did not create them`
        : '',
      (object.unchecked ?? []).length > 0
        ? `not checked, deleted with their parent: ${(object.unchecked ?? []).join(', ')}`
        : '',
      ...object.reasons,
    ].filter(Boolean);
    const regardless = (object.heldByRefused ?? 0) + (object.heldUnread ?? 0);
    return {
      object: object.objectApiName,
      created: 0,
      refused: object.refused,
      deleted: object.deleted,
      kept: object.keptChanged + object.keptDependents + object.refused,
      ...(regardless > 0 ? { keptRegardless: regardless } : {}),
      ...(reasons.length > 0 ? { reason: reasons.join('; ').slice(0, 2_000) } : {}),
    };
  });
  return withJobsStillWriting(withRelationsGivenBack(objects, answer), answer);
}

/** What a run wrote, per object, as a step names it. */
function runObjects(count: EnvRunCount | undefined): EnvStepObject[] {
  return (count?.objects ?? []).map((object) => ({
    object: object.object,
    created: object.created,
    refused: object.refused,
    deleted: 0,
    kept: 0,
    ...(object.errors.length > 0
      ? { reason: object.errors.slice(0, 5).join('; ').slice(0, 2_000) }
      : {}),
  }));
}

/**
 * Whether `--json` answered that the run's gate refused it (`refusedSummary`):
 * no run to read, which is no misreading. Its reason is its last line on stderr.
 */
function isRefusedSummary(stdout: string): boolean {
  try {
    const answer = JSON.parse(stdout) as { refused?: { code?: unknown } } | null;
    return typeof answer?.refused?.code === 'string';
  } catch {
    return false;
  }
}

/**
 * What a script printed on stdout read with `read`, or undefined, the reason
 * said.
 *
 * @param refusedToo - Read an answer that says its gate refused the run too:
 *   a masking's, which carries its messages beside `refused`.
 */
function answerOf<T>(
  read: (stdout: string) => T,
  stdout: string,
  say: (line: string) => void,
  refusedToo = false,
): T | undefined {
  if (stdout.trim() === '' || (!refusedToo && isRefusedSummary(stdout))) return undefined;
  try {
    return read(stdout);
  } catch (err: unknown) {
    if (err instanceof StepAnswerError) {
      say(`  ${err.message}`);
      return undefined;
    }
    throw err;
  }
}

/**
 * What a run of a resource is taken back from: the summary it printed, kept
 * beside the state, or — for a run stopped before it printed one — its run
 * file, by its id, which the seed writes as the org takes its records; for a
 * frozen run, the configuration it was given, which names the sas its loads
 * are kept in; or nothing, for a run that never wrote: no summary and no run
 * file.
 */
export function removalSubjectOf(
  run: { n: number; summary?: string; runId?: string; sas?: string; script?: string },
  where: Where,
  deps: Pick<EnvStepDeps, 'store' | 'journalDir'>,
  resource?: string,
): string | undefined {
  const frozen = resourceOfSas(run.sas);
  if (frozen !== undefined) {
    const file = deps.store.fileOf(
      where.organizationId,
      where.env,
      runTemplatePathOf(frozen, run.n),
    );
    return existsSync(file) ? file : undefined;
  }
  if (run.summary !== undefined) {
    const file = deps.store.fileOf(where.organizationId, where.env, run.summary);
    if (existsSync(file)) return file;
  }
  if (
    run.runId !== undefined &&
    existsSync(join(deps.journalDir, SEED_RUNS_DIR, `${run.runId}.ndjson`))
  ) {
    return run.runId;
  }
  // A replay stopped before it answered: the payload it was given names the
  // checkpoint it replays, which its removal is named by.
  if (run.script === REPLAY_SCRIPT && resource !== undefined) {
    const file = deps.store.fileOf(
      where.organizationId,
      where.env,
      runTemplatePathOf(resource, run.n),
    );
    return existsSync(file) ? file : undefined;
  }
  return undefined;
}

/**
 * The run of `sandforge users` a run of a users resource is, by the number
 * the script gave it: the one its answer, kept as its summary, names; for a
 * run stopped before it answered, the one run file the script began on this
 * machine after the environment launched it, and before it ended when its
 * end is known, that no other run of the resource names, adopted; none, for
 * a run its script refused before its
 * first write, which begins no run file; or, for any other, why nobody can
 * say which it was — never guessed.
 */
export type EnvUsersRunOf =
  | { run: number; file: string; adopted?: true }
  | { none: true }
  | { unknown: string };

/** A run file of `sandforge users`, in its org's folder. */
const USERS_RUN_FILE = /^run-([1-9]\d{0,5})\.json$/;

/**
 * How far before the environment's launch a run file's start may read: the
 * state is stamped on the org's clock, the run file on this machine's.
 */
const USERS_CLOCK_LEEWAY_MS = 60_000;

/** What of a run file of `sandforge users` tells when it began, and whether a removal took it back. */
const usersRunBegunSchema = z
  .object({
    run: z.number().int().positive(),
    startedAt: z.string(),
    removals: z.array(z.object({ status: z.string() }).loose()).optional(),
  })
  .loose();

export function usersRunOf(
  run: Pick<EnvRun, 'n' | 'summary' | 'startedAt' | 'exitCode' | 'endedAt'>,
  runs: ReadonlyArray<Pick<EnvRun, 'n' | 'summary'>>,
  where: Where,
  deps: Pick<EnvStepDeps, 'store' | 'journalDir'>,
): EnvUsersRunOf {
  const named = (
    summary: string | undefined,
    of: Where = where,
  ): { run: number; file: string } | undefined => {
    if (summary === undefined) return undefined;
    const file = deps.store.fileOf(of.organizationId, of.env, summary);
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      return undefined;
    }
    const number = usersRunNumberOf(text);
    return number !== undefined ? { run: number, file } : undefined;
  };
  const own = named(run.summary);
  if (own !== undefined) return own;
  const claimed = new Set(
    runs.flatMap((other) => (other.n === run.n ? [] : [named(other.summary)?.run ?? 0])),
  );
  // A run file names no environment: the runs the other environments of
  // the org name are theirs, begun as close to this one's failure as they were.
  const others = deps.store.othersOf(where.organizationId, where.env);
  for (const { env, state } of others.states) {
    for (const resource of Object.values(state.resources)) {
      if (resource.kind !== 'users') continue;
      for (const each of resource.runs) {
        if (each.summary === undefined) continue;
        claimed.add(named(each.summary, { organizationId: where.organizationId, env })?.run ?? 0);
      }
    }
  }
  const folder = join(deps.journalDir, 'users', organizationKey(where.organizationId));
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    names = [];
  }
  const since = Date.parse(run.startedAt) - USERS_CLOCK_LEEWAY_MS;
  // A run that ended began no run file after it: a later one is another
  // environment's, or a run typed by hand, which this one never takes back.
  const until =
    run.endedAt !== undefined ? Date.parse(run.endedAt) + USERS_CLOCK_LEEWAY_MS : Infinity;
  const began = names.flatMap((name) => {
    const number = Number(USERS_RUN_FILE.exec(name)?.[1] ?? 0);
    if (number === 0 || claimed.has(number)) return [];
    const file = join(folder, name);
    try {
      const read = usersRunBegunSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
      // A run a removal took back whole holds nothing left to take.
      const takenBack = read.success && read.data.removals?.at(-1)?.status === 'success';
      return read.success &&
        read.data.run === number &&
        !takenBack &&
        Date.parse(read.data.startedAt) >= since &&
        Date.parse(read.data.startedAt) <= until
        ? [{ run: number, file }]
        : [];
    } catch {
      return [];
    }
  });
  const [one] = began;
  // A state that does not read may name it: which environment's it is, nobody can say.
  if (one !== undefined && began.length === 1 && others.unread.length > 0) {
    return {
      unknown:
        `its run ${run.n} stopped before it answered, and run ${one.run} of ${commandOf('users')} ` +
        `began on this machine after it was launched, which the state of ` +
        `${others.unread.join(', ')} on this org may name, but that state does not read: whose ` +
        `it is, nobody can say. ${commandOf('users')} remove --run <n> undoes one`,
    };
  }
  if (one !== undefined && began.length === 1) return { ...one, adopted: true };
  // Refused before its first write, the script begins no run file.
  if (began.length === 0 && (run.exitCode === FAILED_EXIT || run.exitCode === 2)) {
    return { none: true };
  }
  return {
    unknown:
      began.length === 0
        ? `its run ${run.n} stopped before it answered, and no run of ${commandOf('users')} ` +
          'began on this machine after it was launched: which it was, nobody can say'
        : `its run ${run.n} stopped before it answered, and ${began.length} runs of ` +
          `${commandOf('users')} began on this machine after it was launched ` +
          `(${began.map((each) => each.run).join(', ')}): which is its, nobody can say. ` +
          `${commandOf('users')} remove --run <n> undoes one`,
  };
}

/**
 * The run of `sandforge users` a users resource converges from: its last
 * live run whose number is known, a run stopped before it answered adopted;
 * and, of a later one nobody can name, why, which the plan says.
 */
export function usersReplacesOf(
  kept: Pick<EnvResourceState, 'runs'> | undefined,
  where: Where,
  deps: Pick<EnvStepDeps, 'store' | 'journalDir'>,
): { run?: number; unknown?: string } {
  let unknown: string | undefined;
  for (const run of [...(kept?.runs ?? [])].reverse()) {
    if (run.takenBack === true) continue;
    const of = usersRunOf(run, kept?.runs ?? [], where, deps);
    if ('run' in of) return { run: of.run, ...(unknown !== undefined ? { unknown } : {}) };
    if ('unknown' in of) unknown ??= of.unknown;
  }
  return unknown !== undefined ? { unknown } : {};
}

/** The checkpoint a replay's run replayed, from its summary or its payload; undefined when neither says. */
export function replayOfRun(
  run: EnvRun,
  resource: string,
  where: Where,
  deps: Pick<EnvStepDeps, 'store' | 'journalDir'>,
): ReplayOfRun | undefined {
  const subject = removalSubjectOf(run, where, deps, resource);
  if (subject === undefined) return undefined;
  try {
    return replayOfSummaryFile(subject);
  } catch {
    return undefined;
  }
}

/**
 * Whether a resource the plan replaces converges in one run of its script,
 * as its kind's replace does (`replacesInOneRun`), from what the state holds
 * of it. Not one the file gives another kind than the state's: a run of the
 * new kind takes back nothing the old one wrote. Nor a replay whose live
 * runs replayed another checkpoint than the one the plan resolved: a replay
 * again purges the replays of its own checkpoint alone, and left the older
 * one's records beside the newer's. Those runs are taken back first, by
 * their own kind's removal, and it runs anew.
 */
export function replacesInOneRunOf(
  resource: EnvFileResource,
  kept: EnvResourceState | undefined,
  where: Where,
  deps: Pick<EnvStepDeps, 'store' | 'journalDir'>,
): boolean {
  if (!replacesInOneRun(resource.kind)) return false;
  if (kept !== undefined && kept.kind !== resource.kind) return false;
  if (kept === undefined || resource.kind !== 'replay') return true;
  const read = resource.checkpoint.read;
  if (read === undefined || 'refusal' in read) return true;
  return kept.runs.every((run) => {
    if (run.takenBack === true) return true;
    const replayed = replayOfRun(run, resource.name, where, deps)?.checkpointId;
    return replayed === undefined || replayed === read.checkpointId;
  });
}

/** How taking back one resource's runs ended. */
export interface RemovalEnd {
  /** Every run taken back whole: nothing of the resource is left in the org. */
  whole: boolean;
  /** The exit code that ended it: 0, 3 (records left), 1 (refused or failed), or the one that stopped it. */
  code: number;
  /** Whether a removal may have deleted records. */
  wrote: boolean;
  steps: EnvStepResult[];
  state: EnvState;
}

/** What a resource's runs are taken back with. */
export interface RemovalAsk {
  resource: string;
  /** The plan's action the removal serves: `delete`, `replace`, or a destroy's `delete`. */
  action: EnvActionKind;
  target: EnvTarget;
  includeChanged: boolean;
  sweep: boolean;
  acceptAutomation: boolean;
  /** The resource's status once every run is taken back whole, and once records are left. */
  ends: { whole: EnvResourceStatus; left: EnvResourceStatus };
}

/**
 * Take back every run of a resource, the last first, through its script's
 * own removal: the resource `destroying` in the state before the first spawn,
 * then `ends.whole` or `ends.left` once they ended. A run taken back whole
 * already costs its removal nothing: it says so from its summary's sidecar,
 * without reaching the org. A removal refused, failed or stopped stops here:
 * the status it had comes back for a refusal, and `destroying` stays for a
 * stop, which the next plan replaces.
 */
export async function removeResource(
  deps: Pick<EnvStepDeps, 'runner' | 'store' | 'journalDir' | 'say'>,
  state: EnvState,
  ask: RemovalAsk,
  signal: AbortSignal,
): Promise<RemovalEnd> {
  const where = { organizationId: state.org.organizationId, env: state.env };
  const before = state.resources[ask.resource];
  if (before === undefined) {
    throw new EnvStateError('invalid', `The state holds no resource ${ask.resource} to destroy`);
  }
  if (before.kind === 'mask') return forgetMask(deps, state, ask);
  let current = await deps.store.update(state, (s) => removalStarted(s, ask.resource));
  const steps: EnvStepResult[] = [];
  let left = false;
  let wrote = false;
  // A users run converges from the one before it, and holds what that one
  // held: its last run known is taken back alone, the earlier with it.
  let usersTaken = false;
  for (const run of [...before.runs].reverse()) {
    if (run.takenBack === true) continue;
    let subject: string | undefined;
    if (before.kind === 'users') {
      if (usersTaken) {
        current = await deps.store.update(current, (s) => runTakenBack(s, ask.resource, run.n));
        continue;
      }
      const of = usersRunOf(run, before.runs, where, deps);
      if ('unknown' in of) {
        // Nobody can say which run of the script it was: what it created is
        // left, said, for the line that takes a run back by hand.
        deps.say(`${ask.resource}: run ${run.n} is not undone: ${of.unknown}`);
        left = true;
        continue;
      }
      subject = 'run' in of ? of.file : undefined;
    } else {
      subject = removalSubjectOf(run, where, deps, ask.resource);
    }
    if (subject === undefined) continue;
    deps.say(
      `${ask.resource}: ${before.kind === 'users' ? 'undoing' : 'deleting what was created by'} run ${run.n}`,
    );
    const line = removeLineOf(before.kind, {
      target: ask.target.alias,
      subject,
      includeChanged: ask.includeChanged,
      acceptAutomation: ask.acceptAutomation,
      sweep: ask.sweep,
      checkpointStore: envCheckpointStoreOf(deps.journalDir),
    });
    const given = withWhatResetsGaveBack(deps.store, where);
    const ran = await deps.runner(line.script, line.args, signal, given);
    const answer = answerOf((out) => readRemovalOf(before.kind, out), ran.stdout, deps.say);
    const deleted = removalObjectsOf(answer).reduce((sum, o) => sum + o.deleted, 0);
    // A user put back as he was, frozen or deactivated again, is a write too.
    const putBack = answer !== undefined && 'undone' in answer ? answer.undone : 0;
    wrote ||=
      answer !== undefined
        ? deleted + putBack + relationsWritten(answer) > 0
        : ran.code !== FAILED_EXIT && ran.code !== 2;
    // A script stopped as it removes ends 3, as one that left records, its
    // answer saying which: read by its code alone, the verb it was stopped
    // under took the resource for one the org had refused part of.
    const stopped = isStopCode(ran.code) || answer?.result.status === 'cancelled';
    const ok = ran.code === DONE_EXIT || ran.code === PARTIAL_EXIT;
    const status: EnvResourceStatus = stopped
      ? 'destroying'
      : ok
        ? ran.code === PARTIAL_EXIT
          ? ask.ends.left
          : ask.ends.whole
        : before.status;
    // A removal refused before its first delete prints nothing on stdout.
    const refusal = stepRefusalOf(ran.code, undefined, ran.stderr);
    steps.push({
      resource: ask.resource,
      action: ask.action,
      phase: 'remove',
      run: run.n,
      script: line.script,
      exitCode: ran.code,
      status,
      ...(run.summary !== undefined ? { summary: run.summary } : {}),
      objects: removalObjects(answer),
      ...(answer !== undefined ? { answer } : {}),
      ...(refusal !== undefined ? { refusal } : {}),
    });
    if (ran.code === PARTIAL_EXIT) left = true;
    if (ran.code === DONE_EXIT) {
      current = await deps.store.update(current, (s) => runTakenBack(s, ask.resource, run.n));
      usersTaken = before.kind === 'users';
    } else if (before.kind === 'users' && ok) {
      // What it kept, it keeps for the runs before it too: none is asked again.
      break;
    }
    if (!ok || stopped) {
      if (!stopped)
        current = await deps.store.update(current, (s) =>
          stepEnded(s, { resource: ask.resource, status: before.status }),
        );
      // A line the script refused ends 2, which no apply or destroy ranks:
      // counted as it came, an apply stopped at a refused removal ended 0.
      const code = isStopCode(ran.code) ? ran.code : stopped ? stopExitCode('SIGINT') : FAILED_EXIT;
      return { whole: false, code, wrote, steps, state: current };
    }
  }
  current = await deps.store.update(current, (s) =>
    stepEnded(s, { resource: ask.resource, status: left ? ask.ends.left : ask.ends.whole }),
  );
  return { whole: !left, code: left ? PARTIAL_EXIT : DONE_EXIT, wrote, steps, state: current };
}

/**
 * Take a mask resource back as a masking is: never unmasked. Its DataOps
 * store is deleted whole — its snapshots, the only copy of the values it
 * wrote over —, the resource `destroying` in the state before, `destroyed`
 * once the store is gone, every run of it taken back. Its records stay as
 * they are, masked. Putting their values back was the person's own act,
 * `sandforge-dataops anonymize --restore`, before.
 */
async function forgetMask(
  deps: Pick<EnvStepDeps, 'store' | 'say'>,
  state: EnvState,
  ask: RemovalAsk,
): Promise<RemovalEnd> {
  const before = state.resources[ask.resource];
  if (before === undefined) {
    throw new EnvStateError('invalid', `The state holds no resource ${ask.resource} to destroy`);
  }
  let current = await deps.store.update(state, (s) => removalStarted(s, ask.resource));
  const store = deps.store.sasOf(state.org.organizationId, state.env, maskStoreOf(ask.resource));
  const last = before.runs.at(-1);
  const step = (status: EnvResourceStatus, exitCode: number, reason: string): EnvStepResult => ({
    resource: ask.resource,
    action: ask.action,
    phase: 'remove',
    run: last?.n ?? 1,
    script: 'sandforge-dataops',
    exitCode,
    status,
    objects: (last?.objects ?? []).map((object) => ({
      object: object.objectApiName,
      created: 0,
      refused: 0,
      deleted: 0,
      kept: 0,
      masked: object.masked ?? 0,
    })),
    // Said of the resource once, not of each object: a masking that found no
    // record has none to carry it.
    reason,
  });
  deps.say(`${ask.resource}: deleting its store ${store}`);
  let forgotten: MaskStoreForgotten;
  try {
    forgotten = await forgetMaskStore(store);
  } catch (err: unknown) {
    const why = err instanceof Error ? err.message : String(err);
    deps.say(`${ask.resource}: ${why}`);
    current = await deps.store.update(current, (s) =>
      stepEnded(s, { resource: ask.resource, status: before.status }),
    );
    return {
      whole: false,
      code: FAILED_EXIT,
      wrote: false,
      steps: [step(before.status, FAILED_EXIT, why)],
      state: current,
    };
  }
  deps.say(maskForgottenLine(ask.resource, forgotten, before));
  for (const run of before.runs) {
    if (run.takenBack === true) continue;
    current = await deps.store.update(current, (s) => runTakenBack(s, ask.resource, run.n));
  }
  current = await deps.store.update(current, (s) =>
    stepEnded(s, { resource: ask.resource, status: ask.ends.whole }),
  );
  return {
    whole: true,
    code: DONE_EXIT,
    // Nothing of the org is written: the store is on this machine.
    wrote: false,
    steps: [step(ask.ends.whole, DONE_EXIT, maskForgottenReason(forgotten, before))],
    state: current,
  };
}

/**
 * The scripts that read the target's automation before they write, and are
 * refused for the emails what still runs sends where it delivers them
 * (`EMAILS_NOT_ACCEPTED`): a seed, a clone, a masking, a frozen load and a
 * replay; and a users run, which asks addresses back in an org that delivers
 * all email only with it (`USERS_EMAILS_OPEN`).
 */
const SCRIPTS_THAT_ASK_FOR_THE_EMAILS: ReadonlySet<string> = new Set([
  'sandforge-seed',
  'sandforge-clone',
  'sandforge-dataops',
  'sandforge-frozen',
  'sandforge-users',
  'sandforge-checkpoint',
]);

/**
 * A resource's line, dry run or run, with the accord of the environment's own
 * line (`--accept-emails`) when its script asks for one: the question it
 * would put has nobody to answer it, and the file holds no such accord, which
 * is the person's to give each time.
 */
export function withEmailsAccepted<L extends { script: string; args: string[] }>(
  line: L,
  acceptEmails: boolean,
): L {
  return acceptEmails && SCRIPTS_THAT_ASK_FOR_THE_EMAILS.has(line.script)
    ? { ...line, args: [...line.args, '--accept-emails'] }
    : line;
}

/**
 * As {@link withEmailsAccepted}, of a mask resource's line: whether it masks
 * beside another masking of the org under way on this machine
 * (`MASKING_UNDER_WAY`), which only the line accepts.
 */
export function withOtherMaskingAccepted<L extends { script: string; args: string[] }>(
  line: L,
  accepted: boolean,
): L {
  return accepted && line.script === 'sandforge-dataops'
    ? { ...line, args: [...line.args, ACCEPT_OTHER_MASKING_FLAG] }
    : line;
}

/** What an apply is given beside its plan. */
export interface EnvApplyInput {
  plan: EnvPlan;
  resolved: EnvFileResolved;
  target: EnvTarget;
  /** The state as the plan read it; undefined when there was none. */
  state: EnvState | undefined;
  /** The dry runs the plan read, by resource: what each run is held to, and the seed it drew. */
  dryRuns: Readonly<Record<string, EnvDryRun>>;
  /** Delete although the target runs automation as the records go: the line's. */
  acceptAutomation: boolean;
  /**
   * Write although the target delivers the emails what still runs sends, or
   * would not say whether it does: the line's, handed to the resources'
   * runs. Not given, not accepted; never `acceptAutomation`.
   */
  acceptEmails?: boolean;
  /**
   * Let Salesforce email the people whose address a users resource asks
   * back: the line's, never the file's. Not given, not accepted.
   */
  acceptUserEmails?: boolean;
  /** Mask although another masking of the org is under way on this machine: the line's. */
  acceptOtherMasking?: boolean;
  /** The line that takes the environment back, records changed since included, as this one is typed. */
  destroyLine?: string;
}

/** A step of an apply: a resource's runs taken back, or its script run. */
type ApplyStep =
  | { phase: 'remove'; resource: string; action: EnvActionKind }
  | { phase: 'run'; resource: string; action: EnvActionKind };

/**
 * The steps of a plan, in the order they run: see the module's comment.
 *
 * @param inOneRun - Whether a resource replaced converges in one run of its
 *   script (`replacesInOneRunOf`); by its kind alone when not given.
 */
export function applySteps(
  plan: EnvPlan,
  state: EnvState | undefined,
  inOneRun: (action: EnvAction) => boolean = (action) => replacesInOneRun(action.kind),
): ApplyStep[] {
  const byName = new Map(plan.actions.map((action) => [action.resource, action]));
  const live = new Set(liveResources(state).map(([name]) => name));
  // A frozen resource's replace is a reload: its run takes back what the
  // loads before it created, or refuses before anything is written.
  const removed = removalOrder(
    state,
    plan.actions
      .filter(
        (a) =>
          (a.action === 'delete' || (a.action === 'replace' && !inOneRun(a))) &&
          live.has(a.resource),
      )
      .map((a) => a.resource),
  ).map((resource): ApplyStep => ({
    phase: 'remove',
    resource,
    action: byName.get(resource)?.action ?? 'delete',
  }));
  const run = plan.actions
    .filter((a) => a.action === 'create' || a.action === 'replace')
    .map((a): ApplyStep => ({ phase: 'run', resource: a.resource, action: a.action }));
  return [...removed, ...run];
}

/** The status of a run step, and the code it counts for in the apply's, from how its script exited. */
function runEnd(
  code: number,
  count: EnvRunCount | undefined,
  planned: number | undefined,
): { status: EnvResourceStatus; counts: number; stops: boolean; short?: string } {
  if (isStopCode(code)) return { status: 'applying', counts: code, stops: true };
  if (code === DONE_EXIT && count !== undefined) {
    const created = count.created;
    if (planned !== undefined && created !== planned) {
      return {
        status: 'partial',
        counts: PARTIAL_EXIT,
        stops: false,
        short: `it created ${created} record(s) of the ${planned} its dry run counted`,
      };
    }
    return { status: 'applied', counts: DONE_EXIT, stops: false };
  }
  if (code === PARTIAL_EXIT) return { status: 'partial', counts: PARTIAL_EXIT, stops: false };
  if (code === UNSTABLE_EXIT) return { status: 'partial', counts: UNSTABLE_EXIT, stops: true };
  return { status: 'failed', counts: FAILED_EXIT, stops: true };
}

/**
 * What a verification of a run found: what the target holds short of what it
 * created, and besides, what says nothing against those records.
 */
type Verified = { short?: string; besides?: string; unstable: boolean } | { unread: string };

/**
 * A run's end, once its verification is read: an applied run whose records
 * are not all there, or whose lookups do not hold, is partial; one whose
 * readings never agreed is partial too and stops the apply, as the
 * verification exits 4. A verification that did not answer leaves the run as
 * its script said it ended, and says so. So does one that found nothing but
 * lookups it could not check, or records others made meanwhile: a partial
 * resource is deleted and made again at the next apply, where the same flow
 * would make the same records, each time.
 */
function verifiedEnd(
  ended: ReturnType<typeof runEnd>,
  verified: Verified | undefined,
): ReturnType<typeof runEnd> {
  if (verified === undefined) return ended;
  if ('unread' in verified) {
    return ended.status === 'applied'
      ? { ...ended, short: `not verified: ${verified.unread}` }
      : ended;
  }
  const found = [verified.short, verified.besides].filter((part) => part !== undefined).join('; ');
  // A frozen load its own verification ended partial, exit 3, says what that
  // verification found, as an applied run does.
  if (ended.status === 'partial' && ended.short === undefined) {
    return found === '' || verified.unstable
      ? ended
      : { ...ended, short: `its verification found ${found}` };
  }
  if (ended.status !== 'applied') return ended;
  if (verified.unstable) {
    return {
      status: 'partial',
      counts: UNSTABLE_EXIT,
      stops: true,
      short: `its verification is unstable: ${verified.short ?? ''}`,
    };
  }
  if (verified.short === undefined) {
    return found === ''
      ? ended
      : { ...ended, short: `applied, and its verification found ${found}` };
  }
  return {
    status: 'partial',
    counts: PARTIAL_EXIT,
    stops: false,
    short: `its verification found ${found}`,
  };
}

/** What a run step is given: its resource, its rank, and where it writes. */
interface RunStepInput {
  resource: EnvFileResource;
  n: number;
  where: Where;
  target: EnvTarget;
  /** The payload the resource converts into, written beside the state. */
  templateFile: string;
  dry: EnvDryRun | undefined;
  /** What it depends on ran first in this apply: its dry run read the org before them. */
  readTooEarly: boolean;
  /** Whether the run replaces runs of it still in the org: a frozen resource's is a reload. */
  replace: boolean;
  /** The line's `--accept-automation` or the file's, which a reload's purge is held to. */
  acceptAutomation: boolean;
  /** The line's `--accept-emails`, handed to a run whose script asks for it. */
  acceptEmails: boolean;
  /** The line's `--accept-user-emails`, handed to a users run. */
  acceptUserEmails: boolean;
  /** The line's `--accept-other-masking`, handed to a masking. */
  acceptOtherMasking: boolean;
  /** Of a users resource replaced, the run of its script it converges from. */
  replacesRun?: number;
  signal: AbortSignal;
}

/** How a run step's script ended, read as every kind is read. */
interface RunStepOutcome {
  state: EnvState;
  script: EnvKindScript;
  code: number;
  count?: EnvRunCount;
  /** The script's own `--json` answer. */
  answer?: unknown;
  /** Its summary, from the state's folder, once there is one. */
  summary?: string;
  /** Whether it may have written records. */
  wrote: boolean;
  /** What a whole run of it creates, as its dry run counted it. */
  planned?: number;
  verified?: Verified;
  /** A reload whose purge took the loads before it whole: their runs are taken back. */
  tookBackEarlier?: true;
  /** A masking's: what it went through per object, and the snapshot it took first. */
  masking?: MaskRunCount;
  /**
   * A masking asked to verify itself: what its verification found, or why it
   * said nothing. Absent when none was asked, or the masking itself did not
   * go through.
   */
  verification?: EnvStepVerification;
  /** What refused or failed the run, as the script's `--json` answer says it. */
  answered?: string;
  /** What the script said on stderr. */
  stderr: string;
}

/**
 * Run a resource's script: the state ahead of the spawn, then the script, then
 * its answer read as its kind reads it.
 *
 * A seed runs under a run id of the environment's making, its draws the dry
 * run's when the file pins none, and its summary is what it printed. A forge
 * run is held to its dry run's count (`--max-total`) and writes its summary
 * beside the state as it goes, which the state names before the spawn: a run
 * stopped part way leaves what it created there for the next apply to take
 * back. A forge run that ended is then verified.
 */
async function runResourceStep(
  deps: EnvStepDeps,
  state: EnvState,
  input: RunStepInput,
): Promise<RunStepOutcome> {
  const { resource, n, where, target, templateFile, dry, signal } = input;
  const env = where.env;
  const dryAnswer = dry !== undefined && 'answer' in dry ? dry.answer : undefined;
  const planned =
    dryAnswer === undefined || input.readTooEarly ? undefined : dryRunCountOf(dryAnswer).created;
  const startedAt = await deps.orgNow();
  if (resource.kind === 'seed') {
    const runId = envRunIdOf(env, resource.name, n);
    // The seed the dry run drew, when the file pins none: the run writes
    // the records the dry run counted.
    const seed =
      resource.run.seed ?? (dryAnswer?.tool === 'sandforge-seed' ? dryAnswer.seed : undefined);
    const current = await deps.store.update(state, (s) =>
      runStarted(s, {
        resource: resource.name,
        kind: 'seed',
        fingerprint: resource.fingerprint,
        dependsOn: resource.dependsOn,
        run: {
          script: 'sandforge-seed',
          runId,
          ...(seed !== undefined ? { seed } : {}),
          startedAt,
        },
      }),
    );
    const line = withEmailsAccepted(
      applyLineOf(resource, {
        target: target.alias,
        templateFile,
        runId,
        summaryFile: '',
        ...(seed !== undefined ? { seed } : {}),
      }),
      input.acceptEmails,
    );
    const ran = await deps.runner(line.script, line.args, signal);
    const answer = answerOf(readSeedRun, ran.stdout, deps.say);
    const count = answer !== undefined ? seedRunCount(answer) : undefined;
    const wrote =
      (count?.created ?? 0) > 0 ||
      existsSync(join(deps.journalDir, SEED_RUNS_DIR, `${runId}.ndjson`));
    const summary =
      answer !== undefined
        ? await deps.store
            .writeFile(where.organizationId, env, runSummaryPathOf(resource.name, n), ran.stdout)
            .then(() => runSummaryPathOf(resource.name, n))
        : undefined;
    // What it created, read back once it ended, as a forge run's is: no seed
    // run was verified, and a file of seed resources never ended unstable.
    const verified =
      ran.code === DONE_EXIT && summary !== undefined && (count?.created ?? 0) > 0
        ? await verifySeedRun(deps, {
            name: resource.name,
            n,
            summaryFile: deps.store.fileOf(where.organizationId, env, summary),
            target: target.alias,
            signal,
          })
        : undefined;
    return {
      state: current,
      script: line.script,
      code: ran.code,
      ...(count !== undefined ? { count } : {}),
      ...(answer !== undefined ? { answer } : {}),
      ...(summary !== undefined ? { summary } : {}),
      wrote,
      ...(planned !== undefined ? { planned } : {}),
      ...(verified !== undefined ? { verified } : {}),
      ...(count?.refusal !== undefined ? { answered: count.refusal } : {}),
      stderr: ran.stderr,
    };
  }

  if (resource.kind === 'frozen') {
    return runFrozenStep(deps, state, input, startedAt, planned);
  }
  if (resource.kind === 'mask') {
    return runMaskStep(deps, state, input, startedAt);
  }
  if (resource.kind === 'users') {
    return runUsersStep(deps, state, input, startedAt);
  }
  if (resource.kind === 'replay') {
    return runReplayStep(deps, state, input, startedAt, planned);
  }
  // A forge run: its summary named in the state before the clone starts it.
  const summary = runSummaryPathOf(resource.name, n);
  const summaryFile = await deps.store.prepareFile(where.organizationId, env, summary);
  const current = await deps.store.update(state, (s) =>
    runStarted(s, {
      resource: resource.name,
      kind: 'forge',
      fingerprint: resource.fingerprint,
      dependsOn: resource.dependsOn,
      run: { script: 'sandforge-clone', summary, startedAt },
    }),
  );
  // Held to its dry run's count: a scope that widened since is refused, not written.
  const maxTotal = dryRunTotalOf(dry);
  // Of the records a query chooses, those its dry run chose and kept: the run
  // writes those, and none the query chooses after.
  const rootsPlanFile =
    resource.kind === 'forge' && resource.run.records !== undefined
      ? forgeRootsPlanFileOf(deps.journalDir, where.organizationId, env, resource.name)
      : undefined;
  const line = withEmailsAccepted(
    applyLineOf(resource, {
      target: target.alias,
      templateFile,
      runId: '',
      summaryFile,
      ...(maxTotal !== undefined ? { maxTotal } : {}),
      ...(rootsPlanFile !== undefined ? { rootsPlanFile } : {}),
    }),
    input.acceptEmails,
  );
  const ran = await deps.runner(line.script, line.args, signal);
  // A production's ids, which no run takes up after this one: a run taken
  // back and made again is planned again.
  if (rootsPlanFile !== undefined) rmSync(rootsPlanFile, { force: true });
  // The summary as the clone wrote it, read back: it says what the run
  // created however it ended, where stdout says nothing of a run killed.
  const kept = existsSync(summaryFile) ? readFileSync(summaryFile, 'utf8') : undefined;
  const answer =
    answerOf(readForgeRun, kept ?? '', deps.say) ?? answerOf(readForgeRun, ran.stdout, deps.say);
  const count = answer !== undefined ? forgeRunCount(answer) : undefined;
  const wrote = count !== undefined ? count.created > 0 : kept !== undefined;
  let verified: Verified | undefined;
  if (ran.code === DONE_EXIT && kept !== undefined && (count?.created ?? 0) > 0) {
    deps.say(`${resource.name}: verifying run ${n}`);
    const checked = await deps.runner(
      line.script,
      forgeVerifyLine({
        summary: summaryFile,
        target: target.alias,
        source: resource.source.alias,
      }),
      signal,
    );
    const verification =
      checked.stdout.trim() === ''
        ? undefined
        : answerOf(readForgeVerify, checked.stdout, deps.say);
    if (verification !== undefined) {
      const short = verificationShortOf(verification);
      const besides = verificationBesidesOf(verification);
      verified = {
        unstable: verification.result.verdict === 'unstable',
        ...(short !== undefined ? { short } : {}),
        ...(besides !== undefined ? { besides } : {}),
      };
    } else if (checked.code !== DONE_EXIT) {
      verified = { unread: `its verification ended ${checked.code} without an answer` };
    }
  }
  return {
    state: current,
    script: line.script,
    code: ran.code,
    ...(count !== undefined ? { count } : {}),
    ...(answer !== undefined ? { answer } : {}),
    ...(kept !== undefined ? { summary } : {}),
    wrote,
    ...(planned !== undefined ? { planned } : {}),
    ...(verified !== undefined ? { verified } : {}),
    // A run that failed past its first objects keeps why in its summary; one
    // its gate refused before its first write says it in its line on stderr,
    // its code named, its summary naming no run to read.
    ...(answer?.error !== undefined ? { answered: answer.error } : {}),
    stderr: ran.stderr,
  };
}

/**
 * Verify what a seed resource's run created, from the summary it printed
 * (`sandforge seed --verify`): what the target holds short of it, unstable
 * when no two readings agreed, or why the verification said nothing.
 */
async function verifySeedRun(
  deps: EnvStepDeps,
  run: { name: string; n: number; summaryFile: string; target: string; signal: AbortSignal },
): Promise<Verified | undefined> {
  deps.say(`${run.name}: verifying run ${run.n}`);
  const checked = await deps.runner(
    SEED_SCRIPT,
    seedVerifyLine({ summary: run.summaryFile, target: run.target }),
    run.signal,
  );
  const verification =
    checked.stdout.trim() === '' ? undefined : answerOf(readSeedVerify, checked.stdout, deps.say);
  if (verification !== undefined) {
    const short = seedVerificationShortOf(verification);
    return {
      unstable: verification.result.verdict === 'unstable',
      ...(short !== undefined ? { short } : {}),
    };
  }
  return checked.code !== DONE_EXIT
    ? { unread: `its verification ended ${checked.code} without an answer` }
    : undefined;
}

/**
 * Run a frozen resource's load: its sas named in the state before the
 * script starts, held to its dry run's count, a reload for a replace. Its
 * answer is kept beside the state, and the verification the load chains
 * after it is read as its own. A load stopped part way keeps its mapping in
 * the sas, which the next apply's reload purges, or the destroy's removal
 * takes back.
 */
async function runFrozenStep(
  deps: EnvStepDeps,
  state: EnvState,
  input: RunStepInput,
  startedAt: string,
  planned: number | undefined,
): Promise<RunStepOutcome> {
  const { resource, n, where, target, templateFile, dry, signal } = input;
  const current = await deps.store.update(state, (s) =>
    runStarted(s, {
      resource: resource.name,
      kind: 'frozen',
      fingerprint: resource.fingerprint,
      dependsOn: resource.dependsOn,
      run: { script: 'sandforge-frozen', sas: frozenSasOf(resource.name), startedAt },
    }),
  );
  // Held to what its dry run counted to insert: a dataset or a target that
  // changed since is refused before its first write, the purge included.
  const maxTotal = dryRunTotalOf(dry);
  // With the accord of the environment's line, as a seed's and a clone's:
  // the load is refused for its emails otherwise, where the org delivers them.
  const line = withEmailsAccepted(
    applyLineOf(resource, {
      target: target.alias,
      templateFile,
      runId: '',
      summaryFile: '',
      replace: input.replace,
      acceptAutomation: input.acceptAutomation,
      ...(maxTotal !== undefined ? { maxTotal } : {}),
    }),
    input.acceptEmails,
  );
  // Run again, it takes back what the runs before it made: a reset's give-back is theirs too.
  const given = withWhatResetsGaveBack(deps.store, where);
  const ran = await deps.runner(line.script, line.args, signal, given);
  const answer = answerOf(readFrozenRun, ran.stdout, deps.say);
  const count = answer !== undefined ? frozenRunCount(answer) : undefined;
  if (count?.refusal !== undefined) {
    deps.say(`${resource.name}: ${withoutRecordIds(count.refusal)}`);
  }
  // Killed, it said nothing: what it wrote is in the sas, which the state names.
  const wrote =
    answer === undefined
      ? isStopCode(ran.code)
      : (count?.created ?? 0) > 0 || reloadDeleted(answer);
  const summary =
    answer !== undefined
      ? await deps.store
          .writeFile(
            where.organizationId,
            where.env,
            runSummaryPathOf(resource.name, n),
            ran.stdout,
          )
          .then(() => runSummaryPathOf(resource.name, n))
      : undefined;
  const verdict = answer?.verdict;
  const verified: Verified | undefined =
    verdict !== undefined
      ? frozenVerdictShortOf(verdict)
      : ran.code === DONE_EXIT && (count?.created ?? 0) > 0
        ? { unread: 'the load chained no verification' }
        : undefined;
  return {
    state: current,
    script: line.script,
    code: ran.code,
    ...(count !== undefined ? { count } : {}),
    ...(answer !== undefined ? { answer } : {}),
    ...(summary !== undefined ? { summary } : {}),
    wrote,
    ...(planned !== undefined ? { planned } : {}),
    ...(verified !== undefined ? { verified } : {}),
    ...(input.replace && answer !== undefined && reloadPurgedWhole(answer)
      ? { tookBackEarlier: true }
      : {}),
    ...(count?.refusal !== undefined ? { answered: count.refusal } : {}),
    stderr: ran.stderr,
  };
}

/**
 * Run a mask resource's masking: the run named in the state before the
 * script starts, its DataOps store the resource's own folder of the state's,
 * which keeps the snapshot the script takes before its first write. Its
 * answer is kept beside the state, and the snapshot's id in the state: a
 * masking stopped before it answered leaves its snapshot in the store all
 * the same, which a destroy deletes with it.
 */
async function runMaskStep(
  deps: EnvStepDeps,
  state: EnvState,
  input: RunStepInput,
  startedAt: string,
): Promise<RunStepOutcome> {
  const { resource, n, where, target, templateFile, signal } = input;
  const current = await deps.store.update(state, (s) =>
    runStarted(s, {
      resource: resource.name,
      kind: 'mask',
      fingerprint: resource.fingerprint,
      dependsOn: resource.dependsOn,
      run: { script: 'sandforge-dataops', startedAt },
    }),
  );
  const store = await deps.store.prepareFolder(
    where.organizationId,
    where.env,
    maskStoreOf(resource.name),
  );
  // With the accord of the environment's own line: a masking is refused for
  // the emails what the org runs sends as the records are written over.
  const line = withOtherMaskingAccepted(
    withEmailsAccepted(
      applyLineOf(resource, {
        target: target.alias,
        templateFile,
        runId: '',
        summaryFile: '',
        store,
      }),
      input.acceptEmails,
    ),
    input.acceptOtherMasking,
  );
  const ran = await deps.runner(line.script, line.args, signal);
  // Refused by its gate, a masking still answers as a run, its code under
  // `refused` beside its messages: the step keeps its answer and its summary,
  // which say it took no snapshot (`tookNoSnapshot`).
  const answer = answerOf(readMaskRun, ran.stdout, deps.say, true);
  const masking = answer !== undefined ? maskRunCount(answer) : undefined;
  if (masking?.refusal !== undefined) {
    deps.say(`${resource.name}: ${withoutRecordIds(masking.refusal)}`);
  }
  const verifies = resource.kind === 'mask' && resource.run.verify === true;
  // Asked of a masking that went through, a verification that said nothing
  // says why, in the script's last words: never taken for one verified. One
  // that answered no masking has nothing to verify: it found no record to
  // mask, ending 0, or a gate refused it after its answer, ending 1 — read as
  // a verification that said nothing, the first ended partial on every apply
  // and the second went on as partial, its refusal dropped.
  const verification: EnvStepVerification | undefined =
    verifies &&
    masking?.wentThrough === true &&
    masking.refusal === undefined &&
    !isStopCode(ran.code)
      ? (masking.verification ?? {
          unread: withoutRecordIds(
            reasonLineOf(ran.stderr) ?? 'its verification said nothing',
          ).slice(0, 4_000),
        })
      : undefined;
  if (verifies && masking !== undefined && masking.wentThrough !== true && ran.code === DONE_EXIT) {
    deps.say(`${resource.name}: no record to mask, so nothing to verify`);
  }
  // Killed, it said nothing: what it masked the store's audit trail keeps.
  const wrote =
    masking !== undefined
      ? masking.objects.some((object) => object.masked > 0)
      : isStopCode(ran.code);
  const summary =
    answer !== undefined
      ? await deps.store
          .writeFile(
            where.organizationId,
            where.env,
            runSummaryPathOf(resource.name, n),
            ran.stdout,
          )
          .then(() => runSummaryPathOf(resource.name, n))
      : undefined;
  return {
    state: current,
    script: line.script,
    code: ran.code,
    // Its verification as its attestation: the Ids of the records a value is
    // left on stay in the run's summary, on this machine.
    ...(answer !== undefined ? { answer: shownMaskAnswer(answer) } : {}),
    ...(summary !== undefined ? { summary } : {}),
    wrote,
    ...(masking !== undefined ? { masking } : {}),
    ...(verification !== undefined ? { verification } : {}),
    ...(masking?.refusal !== undefined ? { answered: masking.refusal } : {}),
    stderr: ran.stderr,
  };
}

/** The refusals of a users run its script refused before its first write: it answers its plan. */
function usersPlanRefusalsOf(stdout: string): string[] | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (usersApplyAnswerSchema.safeParse(raw).success) return undefined;
  const read = usersPlanAnswerSchema.safeParse(raw);
  return read.success ? (read.data.refusals ?? []).map((refusal) => refusal.message) : undefined;
}

/**
 * Run a users resource: the run named in the state before the script
 * starts, given the run it converges from when it replaces one. Its answer
 * is kept beside the state as the run's summary, which names the run of the
 * script a removal takes back. A run refused before its first write answers
 * its plan, and wrote nothing; one stopped before it answered is told by the
 * run file the script began ({@link usersRunOf}).
 */
async function runUsersStep(
  deps: EnvStepDeps,
  state: EnvState,
  input: RunStepInput,
  startedAt: string,
): Promise<RunStepOutcome> {
  const { resource, n, where, target, templateFile, signal } = input;
  const current = await deps.store.update(state, (s) =>
    runStarted(s, {
      resource: resource.name,
      kind: 'users',
      fingerprint: resource.fingerprint,
      dependsOn: resource.dependsOn,
      run: { script: USERS_SCRIPT, startedAt },
    }),
  );
  const line = withEmailsAccepted(
    applyLineOf(resource, {
      target: target.alias,
      templateFile,
      runId: '',
      summaryFile: '',
      acceptAutomation: input.acceptAutomation,
      acceptUserEmails: input.acceptUserEmails,
      ...(input.replacesRun !== undefined ? { replacesRun: input.replacesRun } : {}),
    }),
    input.acceptEmails,
  );
  const ran = await deps.runner(line.script, line.args, signal);
  const refusals = usersPlanRefusalsOf(ran.stdout);
  const answer =
    refusals === undefined ? answerOf(readUsersApply, ran.stdout, deps.say) : undefined;
  const count = answer !== undefined ? usersRunCount(answer) : undefined;
  // Failed with no answer: it may have written all the same, once it began
  // its run file, which it does before its first write.
  const begun =
    answer === undefined && refusals === undefined && ran.code === FAILED_EXIT
      ? 'run' in
        usersRunOf(
          { n, startedAt, exitCode: FAILED_EXIT },
          current.resources[resource.name]?.runs ?? [],
          where,
          deps,
        )
      : false;
  // One stopped before its end holds, in its run file, what the run it
  // replaced held, whatever it wrote itself.
  const wrote =
    answer !== undefined
      ? answer.users.some((user) => user.done.length > 0) || answer.stopped !== undefined
      : begun || (refusals === undefined && ran.code !== FAILED_EXIT && ran.code !== 2);
  const summary =
    answer !== undefined
      ? await deps.store
          .writeFile(
            where.organizationId,
            where.env,
            runSummaryPathOf(resource.name, n),
            ran.stdout,
          )
          .then(() => runSummaryPathOf(resource.name, n))
      : undefined;
  const answered = count?.refusal ?? (refusals !== undefined ? refusals.join(' ') : undefined);
  return {
    state: current,
    script: line.script,
    code: ran.code,
    ...(count !== undefined ? { count } : {}),
    ...(answer !== undefined ? { answer } : {}),
    ...(summary !== undefined ? { summary } : {}),
    wrote,
    // Converged from the run before it, it holds what that one held, which
    // no removal takes back again.
    ...(input.replacesRun !== undefined && answer !== undefined ? { tookBackEarlier: true } : {}),
    ...(answered !== undefined && answered !== '' ? { answered } : {}),
    stderr: ran.stderr,
  };
}

/**
 * Run a replay resource: the replay named in the state before the script
 * starts, held to its dry run's count, a replay again (`--again`) for a
 * replace, whose purge takes back what the replays before it created. Its
 * answer is kept beside the state, and names the checkpoint its removal is
 * named by; one stopped before it answered is named by the payload it was
 * given, which names the same.
 */
async function runReplayStep(
  deps: EnvStepDeps,
  state: EnvState,
  input: RunStepInput,
  startedAt: string,
  planned: number | undefined,
): Promise<RunStepOutcome> {
  const { resource, n, where, target, templateFile, dry, signal } = input;
  const current = await deps.store.update(state, (s) =>
    runStarted(s, {
      resource: resource.name,
      kind: 'replay',
      fingerprint: resource.fingerprint,
      dependsOn: resource.dependsOn,
      run: { script: REPLAY_SCRIPT, startedAt },
    }),
  );
  const maxTotal = dryRunTotalOf(dry);
  const line = withEmailsAccepted(
    applyLineOf(resource, {
      target: target.alias,
      templateFile,
      runId: '',
      summaryFile: '',
      replace: input.replace,
      acceptAutomation: input.acceptAutomation,
      checkpointStore: envCheckpointStoreOf(deps.journalDir),
      ...(maxTotal !== undefined ? { maxTotal } : {}),
    }),
    input.acceptEmails,
  );
  // Run again, it takes back what the runs before it made: a reset's give-back is theirs too.
  const given = withWhatResetsGaveBack(deps.store, where);
  const ran = await deps.runner(line.script, line.args, signal, given);
  const answer = answerOf(readReplayRun, ran.stdout, deps.say);
  const count = answer !== undefined ? replayRunCount(answer) : undefined;
  // Killed, it said nothing: what it wrote, the store of checkpoints keeps.
  const wrote = answer !== undefined ? (count?.created ?? 0) > 0 : isStopCode(ran.code);
  const summary =
    answer !== undefined
      ? await deps.store
          .writeFile(
            where.organizationId,
            where.env,
            runSummaryPathOf(resource.name, n),
            ran.stdout,
          )
          .then(() => runSummaryPathOf(resource.name, n))
      : undefined;
  return {
    state: current,
    script: line.script,
    code: ran.code,
    ...(count !== undefined ? { count } : {}),
    ...(answer !== undefined ? { answer } : {}),
    ...(summary !== undefined ? { summary } : {}),
    wrote,
    ...(planned !== undefined ? { planned } : {}),
    ...(input.replace && answer !== undefined && replayPurgedWhole(answer)
      ? { tookBackEarlier: true }
      : {}),
    ...(count?.refusal !== undefined ? { answered: count.refusal } : {}),
    stderr: ran.stderr,
  };
}

/**
 * How a masking ended: applied once it went through every record and left
 * no value as it was; partial when it left some, refused by the org, or left
 * as they are because its snapshot holds no copy of them or because no one may
 * change them, which it says; as every run ends otherwise, a field the org does not show the user among them,
 * which the script refuses before it writes.
 *
 * Asked to verify itself, it is partial too when its verification found a
 * value left or a record not read, or said nothing. The script then ends 1
 * for its verification, its run having gone through: answered with a masking
 * and no refusal, the run's own end is read from its answer. One that
 * answered no masking was not verified, and ends by its exit code alone.
 */
function maskEnd(
  code: number,
  masking: MaskRunCount | undefined,
  verify: { asked: boolean; found?: EnvStepVerification },
  /** sf CLI alias of the org, which the lines it gives name. */
  alias: string,
): ReturnType<typeof runEnd> {
  const verified = verify.asked && masking?.wentThrough === true;
  const ran = verified && code === FAILED_EXIT && masking?.refusal === undefined ? DONE_EXIT : code;
  const ended = runEnd(ran, undefined, undefined);
  if (ran !== DONE_EXIT && ran !== PARTIAL_EXIT) return ended;
  const shorts: string[] = [];
  const objects = masking?.objects ?? [];
  const noCopy = objects.reduce((sum, object) => sum + (object.notInSnapshot ?? 0), 0);
  const own = objects.reduce((sum, object) => sum + (object.createdByRunUser ?? 0), 0);
  const never = objects.map((o) => ({ objectApiName: o.object, records: o.neverChanged ?? 0 }));
  const neverChanged = never.reduce((sum, { records }) => sum + records, 0);
  const notAllowed = objects.flatMap(({ object, notAllowed: of }) =>
    of ? [{ objectApiName: object, ...of }] : [],
  );
  const inPart = masking?.inPart ?? [];
  const changed = objects.reduce((sum, object) => sum + (object.changedMeanwhile ?? 0), 0);
  const left =
    objects.reduce((sum, o) => sum + o.notMasked - (o.notAllowed?.records ?? 0), 0) -
    noCopy -
    neverChanged -
    recordsInPart(inPart) -
    changed;
  if (ran === DONE_EXIT && (masking?.short !== undefined || left > 0)) {
    shorts.push(
      masking?.short ??
        `${left} record(s) still hold their original values: the next apply masks them again`,
    );
  }
  if (inPart.length > 0) {
    shorts.push(
      `${inPartWords(inPart, 'record(s) masked in part')}: the org takes no other value there ` +
        'until what refuses it is changed',
    );
  }
  if (changed > 0) {
    shorts.push(
      `${changed} record(s) left as someone changed them while their update waited to go again, ` +
        'the org refusing nothing of them: the next apply masks them',
    );
  }
  if (noCopy > 0) {
    shorts.push(
      `${noCopy} record(s) keep their original values, as its snapshot holds no copy of them` +
        (own > 0
          ? `, ${own} of them created by the user it writes as, most likely by a flow or a ` +
            'trigger its updates start: the next apply masks them, and leaves new ones unless ' +
            'that automation is turned off meanwhile'
          : ': the next apply masks them'),
    );
  }
  if (neverChanged > 0) shorts.push(neverChangedShort(never, { onPage: false, alias }));
  if (notAllowed.length > 0) shorts.push(notAllowedShort(notAllowed));
  if (masking?.leftNotKept) {
    shorts.push(
      'what it left could not be kept with its snapshot, whose verification says incomplete, as ' +
        'this machine took no more writes: the next apply masks again, with a snapshot of its own',
    );
  }
  if (masking?.createdUntold) {
    shorts.push(
      `it could not check whether records were created in ${masking.createdUntold.join(', ')} ` +
        'while it was under way, and any that were keep their values: the next apply masks ' +
        'again, with a snapshot of its own',
    );
  }
  if (masking?.namesNotRead) {
    const objects = masking.namesNotRead.join(', ');
    shorts.push(
      `the run could not tell, in ${objects}, whom the texts it masked are about, and names may ` +
        `stay in those texts: restore its snapshot ${masking.snapshotId ?? ''}, let the user it ` +
        `connects as read ${objects}, and apply again; or mask those fields with a method that ` +
        'replaces them whole, nullify or constant',
    );
  }
  if (masking?.historyToDelete) {
    const resume = `${commandOf('dataops')} anonymize, with the resource's store and --resume, deletes`;
    shorts.push(
      'it left some of the field history or of the posts of the feed it was asked to delete, ' +
        'which may hold values it masked: ' +
        (masking.historyToDelete === 'set'
          ? `its set of slices ${masking.snapshotId ?? ''} stays open, and the next apply is ` +
            `refused until ${resume} them`
          : `the next apply masks again and deletes them, or ${resume} them alone`),
    );
  }
  if (masking?.lateNotCounted) {
    shorts.push(
      `whether ${masking.lateNotCounted.join(', ')} records created during the run were left ` +
        'unmasked is not known, as they were not counted: its set of slices ' +
        `${masking.snapshotId ?? ''} stays open, and the next apply is refused until it is ` +
        `resumed or given up, with ${commandOf('dataops')} anonymize and the resource's store, ` +
        '--resume or --abandon',
    );
  }
  const unverified = verified ? maskVerifiedShort(verify.found) : undefined;
  if (unverified !== undefined) shorts.push(unverified);
  if (shorts.length > 0) {
    return { status: 'partial', counts: PARTIAL_EXIT, stops: false, short: shorts.join('; ') };
  }
  return ran === DONE_EXIT ? { status: 'applied', counts: DONE_EXIT, stops: false } : ended;
}

/**
 * A masking's step objects: per object what it masked and what the org
 * refused. The snapshot it took first is the step's (`snapshot`): put on its
 * first object, it read as that object's alone.
 */
function maskObjects(masking: MaskRunCount | undefined): EnvStepObject[] {
  return (masking?.objects ?? []).map((object) => ({
    object: object.object,
    created: 0,
    refused: object.refused,
    deleted: 0,
    kept: 0,
    masked: object.masked,
    ...(object.nothingToMask !== undefined ? { nothingToMask: object.nothingToMask } : {}),
  }));
}

/**
 * The payload a resource's run is given: a seed's template with the parents
 * its draws are handed, read from the runs of the resources they draw from as
 * the state names them now; a frozen resource's configuration, its sas
 * prepared in the state's folder; or why the run cannot start.
 */
async function runPayloadOf(
  deps: EnvStepDeps,
  state: EnvState,
  resource: EnvFileResource,
  where: Where,
  target: EnvTarget,
): Promise<{ payload: unknown } | { refusal: string }> {
  if (resource.kind === 'frozen') {
    const sasDir = await deps.store.prepareFolder(
      where.organizationId,
      where.env,
      frozenSasOf(resource.name),
    );
    return { payload: payloadOf(resource, { sasDir }) };
  }
  if (resource.kind === 'replay') {
    // What it replays, by the id the plan resolved: what a removal of a
    // replay stopped before it answered is named by.
    const read = resource.checkpoint.read;
    if (read === undefined || 'refusal' in read) {
      return { refusal: read?.refusal ?? 'its checkpoint was not resolved: plan again' };
    }
    return {
      payload: {
        command: 'replay',
        checkpoint: { id: read.checkpointId, organizationId: read.organizationId },
        // The mode it masks in, which a replay stopped before it answered says nowhere else.
        choices: {
          mask: resource.run.mask === true,
          ...(resource.run.everything === true ? { anonymizationMode: 'everything' } : {}),
        },
      },
    };
  }
  if (resource.kind !== 'seed' || (resource.run.draws ?? []).length === 0) {
    return { payload: payloadOf(resource, {}) };
  }
  const drawn = await drawnOf(
    resource,
    state,
    new Set(),
    { ...where, target: target.alias },
    { store: deps.store, journalDir: deps.journalDir },
  );
  if (drawn.refusals.length > 0) return { refusal: drawn.refusals.join(' ') };
  return { payload: payloadOf(resource, { drawn: drawn.ids }) };
}

/**
 * The state with each resource the plan keeps, or says drifted, applied from
 * the file as it stands: its fingerprint, which chains those of what it
 * depends on, is the file's. What it writes did not change — the plan would
 * replace it otherwise —: only a masking under it changed, which runs again
 * over the records it masked and makes no record for it to be replaced with.
 * Left as it was, the next plan read the chain that moved as a change of its
 * own, and replaced it. The state itself when none moved.
 */
export function withKeptFingerprints(
  state: EnvState,
  plan: Pick<EnvPlan, 'actions'>,
  resources: ReadonlyMap<string, Pick<EnvFileResource, 'fingerprint'>>,
): EnvState {
  let next = state;
  for (const action of plan.actions) {
    if (action.action !== 'keep' && action.action !== 'drifted') continue;
    const kept = next.resources[action.resource];
    const fingerprint = resources.get(action.resource)?.fingerprint;
    if (
      kept === undefined ||
      fingerprint === undefined ||
      kept.recovered === true ||
      kept.status === 'destroyed' ||
      kept.fingerprint === fingerprint
    ) {
      continue;
    }
    next = {
      ...next,
      resources: { ...next.resources, [action.resource]: { ...kept, fingerprint } },
    };
  }
  return next;
}

/**
 * The code of an apply whose checkpoint before the first write was not
 * taken: `STOPPED` for a stop signal, the checkpoint script's own refusal
 * where it gave one (`RUN_WRITING`, `PERMISSIONS`…), as a plan names it, and
 * `CHECKPOINT_REFUSED` otherwise, as a clone, a seed or a sync whose
 * `--checkpoint-first` could not be taken says it. It said a sentence alone.
 * Exported so it can be tested.
 */
export function notTakenCode(exitCode: number, answer: unknown): string {
  if (isStopCode(exitCode)) return 'STOPPED';
  const refusal = (answer as { refusal?: { code?: unknown } } | null | undefined)?.refusal;
  return typeof refusal?.code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(refusal.code)
    ? refusal.code
    : CHECKPOINT_REFUSED;
}

/**
 * Why a resource given another kind is not run: its former kind's removal
 * left records, which the next apply's removal leaves again, as it never
 * takes back a record changed since its run. A destroy that takes those
 * too lets the next apply run the new kind; those the org refused, it leaves
 * as well, and their reader is sent to what the org said of them.
 */
function formerKindLeftWhy(
  former: EnvResourceState['kind'] | undefined,
  steps: readonly EnvStepResult[],
): string {
  const objects = steps.flatMap((step) => step.objects).filter((object) => object.kept > 0);
  const left = objects.map(
    (object) => `${object.object}: ${object.reason ?? `${object.kept} kept`}`,
  );
  const { taken, regardless } = keptByOption(objects);
  const option = `${commandOf('env')} destroy --include-changed`;
  return (
    `its removal left records of its former kind, ${former ?? 'another kind'}, in the org` +
    (left.length > 0 ? ` (${left.join('; ')})` : '') +
    ': its new kind runs once none is left' +
    (taken.length > 0 || regardless.length === 0
      ? `, and the next apply leaves them again. ${option} deletes them with the rest of the ` +
        'environment, records changed since included; apply then creates it as the file says'
      : `. ${keptRegardlessWords(option)}, then apply again, which deletes them first`) +
    (taken.length > 0 && regardless.length > 0
      ? `. ${keptRegardlessWords(option, `${recordsOf(regardless)} of them`)} first`
      : '')
  );
}

/** The status a run result says, from the exit code an apply or a destroy ends with. */
export function statusOf(exitCode: number): EnvRunResult['status'] {
  if (exitCode === DONE_EXIT) return 'success';
  if (isStopCode(exitCode)) return 'cancelled';
  if (exitCode === FAILED_EXIT) return 'failure';
  return 'partial';
}

/**
 * Apply a plan to its org: see the module's comment. Refused before its first
 * step — the plan refuses, another apply holds the org, the state moved since
 * the plan — it writes nothing and ends 1.
 */
export async function applyPlan(deps: EnvStepDeps, input: EnvApplyInput): Promise<EnvRunOutcome> {
  const { plan, target, resolved } = input;
  const env = resolved.checked.file.name;
  /** Refused before its first step, under the codes of what refused it where they are known. */
  const refused = (
    refusal: string,
    state = input.state,
    codes: readonly string[] = [],
  ): EnvRunOutcome => ({
    result: {
      plan,
      steps: [],
      status: 'failure',
      refusal,
      ...(codes.length > 0 ? { refusalCodes: [...codes] } : {}),
      state: { serial: state?.serial ?? 0 },
    },
    exitCode: FAILED_EXIT,
  });
  if (plan.refusal !== undefined) return refused(plan.refusal, input.state, plan.refusalCodes);
  const resources = new Map(resolved.resources.map((resource) => [resource.name, resource]));
  // Read before any step: a removal that goes first changes what the state holds of it.
  const inOneRun = new Set(
    plan.actions.flatMap((action) => {
      const resource = resources.get(action.resource);
      return action.action === 'replace' &&
        resource !== undefined &&
        replacesInOneRunOf(
          resource,
          input.state?.resources[action.resource],
          { organizationId: target.organizationId, env },
          deps,
        )
        ? [action.resource]
        : [];
    }),
  );
  const steps = applySteps(plan, input.state, (action) => inOneRun.has(action.resource));
  // Which runs went in a lower mode, read before a step moves the state too.
  const lessOf = new Map(
    resolved.resources.map((resource) => {
      const kept = input.state?.resources[resource.name];
      const fileOf = (path: string): string => deps.store.fileOf(target.organizationId, env, path);
      const modes = kept !== undefined ? modesOfRuns(resource.name, kept, fileOf) : undefined;
      return [resource.name, runsInLess(resource, kept, modes)];
    }),
  );
  const personalDataLeft = (done: readonly EnvStepResult[]) =>
    leftByApply({
      plan,
      steps: done,
      lessOf,
      destroyLine: input.destroyLine ?? wholeDestroyLine(plan.org.alias ?? plan.org.organizationId),
    });
  const beforeTake = plan.checkpoints?.find((c) => c.step === 'before');
  const afterTake = plan.checkpoints?.find((c) => c.step === 'after');
  if (steps.length === 0 && afterTake === undefined) {
    const left = personalDataLeft([]);
    if (left.length > 0) {
      deps.say('nothing was written: what stays there of a lower mode is said below');
      return {
        result: {
          plan,
          steps: [],
          personalDataLeft: left,
          status: 'partial',
          state: { serial: input.state?.serial ?? 0 },
        },
        exitCode: PARTIAL_EXIT,
      };
    }
    // An apply leaves what drifted as it is, and says so as its plan does.
    const lines = planDrifts(plan)
      ? nothingToDoLines(plan, target.alias, 'nothing was written')
      : ['nothing to do: the org holds the environment as the file describes it'];
    for (const line of lines) deps.say(line);
    return {
      result: { plan, steps: [], status: 'success', state: { serial: input.state?.serial ?? 0 } },
      exitCode: DONE_EXIT,
    };
  }

  const taken = acquireEnvLock(
    deps.locksDir,
    target.organizationId,
    { operation: 'apply' satisfies EnvLockOperation, env, alias: target.alias },
    deps.lockOptions,
  );
  if ('busy' in taken) {
    const busy = lockRefusal(taken.busy);
    return refused(busy.message, input.state, [busy.code]);
  }
  const stop = new AbortController();
  let stoppedBy: StopSignal | undefined;
  const release = (deps.onStop ?? onStopSignal)((signal) => {
    stoppedBy = signal;
    deps.say(
      `\nstopped by ${signal}: the step under way stops before its next call to the org, and ` +
        'the state keeps what it wrote; apply again takes up from there',
    );
    stop.abort();
  });
  try {
    // Another apply, or a cache put back, since the plan: refused, never
    // written over.
    let current: EnvState;
    try {
      const read = await deps.store.read(target.organizationId, env);
      const moved =
        (read === undefined) !== (input.state === undefined) ||
        (read !== undefined &&
          (read.serial !== input.state?.serial || read.lineage !== input.state.lineage));
      if (moved) {
        return refused(
          `The state of ${env} on ${target.alias} changed since the plan (another apply or ` +
            'destroy ran, or a cache put back another state). Nothing was written: plan again.',
          read,
          [STATE_MOVED],
        );
      }
      current =
        read ??
        newEnvState({
          env,
          org: {
            organizationId: target.organizationId,
            kind: target.kind,
            username: target.username,
            alias: target.alias,
            ...(target.host !== undefined ? { host: target.host } : {}),
          },
          fileDigest: resolved.digest,
          sandforgeVersion: deps.sandforgeVersion,
        });
    } catch (err: unknown) {
      if (err instanceof EnvStateError) {
        return refused(err.message, input.state, [stateRefusal(err).code]);
      }
      throw err;
    }
    // The host the org answers on, kept: what proves its refresh to the next plan.
    current = {
      ...withOrgHost(current, target.host),
      file: { digest: resolved.digest },
      sandforgeVersion: deps.sandforgeVersion,
    };

    const where = { organizationId: target.organizationId, env };
    const results: EnvStepResult[] = [];
    const skipped: Array<{ resource: string; why: string }> = [];
    const codes: number[] = [];
    /** Resources whose run did not end whole: what depends on them does not run. */
    const notWhole = new Map<string, string>();
    let wrote = false;
    let stoppedCode: number | undefined;
    /** Whether the signal this apply heard left something of it undone (`envStop.ts`). */
    let cut = false;
    /**
     * The step a failure stopped the apply at, in words. The resources after
     * it went unnamed, while one its dependency kept from running was named:
     * the answer read as if the file held nothing more.
     */
    let stoppedAt: string | undefined;
    const stopAt = (step: ApplyStep): void => {
      stoppedAt = step.phase === 'remove' ? `the removal of ${step.resource}` : step.resource;
    };
    /** The resources this apply ran the script of. */
    const runThisApply = new Set<string>();
    /** The steps that began, for an error to name those it kept from running. */
    let began = 0;
    const checkpoints: EnvCheckpointStepResult[] = [];
    const org = { alias: target.alias, kind: target.kind };
    const settings = takeSettingsOf(resolved.checked.file);

    // Before the first write, or nothing is written: an environment applied
    // without it would leave destroy --rewind nothing to return to.
    if (beforeTake !== undefined && steps.length > 0) {
      const taken = await takeEnvCheckpoint(
        deps,
        {
          org,
          step: 'before',
          name: beforeTake.name,
          ...settings,
        },
        stop.signal,
      );
      checkpoints.push(taken.result);
      if (taken.checkpoint === undefined) {
        const code =
          stoppedBy !== undefined
            ? stopExitCode(stoppedBy)
            : isStopCode(taken.result.exitCode)
              ? taken.result.exitCode
              : FAILED_EXIT;
        return {
          result: {
            plan,
            steps: [],
            checkpoints,
            status: statusOf(code),
            refusal:
              `The checkpoint before the first write, '${beforeTake.name}', was not taken ` +
              `(${taken.result.refusal ?? `exit ${taken.result.exitCode}`}). Nothing was written.`,
            refusalCodes: [notTakenCode(code, taken.result.answer)],
            state: { serial: current.serial },
          },
          exitCode: code,
        };
      }
      const id = taken.checkpoint;
      current = await deps.store.update(current, (s) => withCheckpoint(s, 'before', id));
    }

    // What the plan keeps under a masking that runs again is applied from the
    // file as it stands, before any step: a stop part way leaves it so too.
    if (withKeptFingerprints(current, plan, resources) !== current) {
      current = await deps.store.update(current, (s) => withKeptFingerprints(s, plan, resources));
    }

    try {
      for (const step of steps) {
        began += 1;
        if (stoppedCode !== undefined || stoppedBy !== undefined) {
          cut = true;
          skipped.push({ resource: step.resource, why: 'the apply was stopped before it' });
          continue;
        }
        if (stoppedAt !== undefined) {
          // Once a resource: its removal and its run are both left.
          if (!skipped.some((skip) => skip.resource === step.resource)) {
            skipped.push({ resource: step.resource, why: `the apply stopped at ${stoppedAt}` });
          }
          continue;
        }
        const resource = resources.get(step.resource);
        const blockedBy = (resource?.dependsOn ?? []).filter((dep) => notWhole.has(dep));
        if (step.phase === 'run' && blockedBy.length > 0) {
          skipped.push({
            resource: step.resource,
            why: `it depends on ${blockedBy.map((dep) => `${dep} (${notWhole.get(dep) ?? 'not whole'})`).join(', ')}`,
          });
          continue;
        }
        // A take, a rewind or an undo of the org's checkpoints would read or
        // write what the step writes as it writes it.
        const busy = checkpointLockRefusal(deps.locksDir, target.organizationId, deps.lockOptions);
        if (busy !== undefined) {
          deps.say(checkpointActRefusal(busy).message);
          codes.push(FAILED_EXIT);
          skipped.push({ resource: step.resource, why: checkpointActRefusal(busy).message });
          stopAt(step);
          continue;
        }

        if (step.phase === 'remove') {
          const accept =
            input.acceptAutomation ||
            resolved.checked.file.resources[step.resource]?.accept?.automation === true;
          const ended = await removeResource(
            deps,
            current,
            {
              resource: step.resource,
              action: step.action,
              target,
              includeChanged: false,
              sweep: false,
              acceptAutomation: accept,
              ends: { whole: 'destroyed', left: 'partial' },
            },
            stop.signal,
          );
          current = ended.state;
          results.push(...ended.steps);
          wrote ||= ended.wrote;
          if (isStopCode(ended.code)) {
            stoppedCode = ended.code;
            continue;
          }
          codes.push(ended.code);
          cut ||= stoppedBy !== undefined && !wentThrough(ended.code);
          if (ended.code !== DONE_EXIT && ended.code !== PARTIAL_EXIT) stopAt(step);
          // The state holds one kind of a resource's runs: another kind runs
          // once every run of the one before is taken back. One gone from the
          // file runs nothing after its removal, and holds nothing back.
          else if (
            !ended.whole &&
            resource !== undefined &&
            current.resources[step.resource]?.kind !== resource.kind
          ) {
            const why = formerKindLeftWhy(current.resources[step.resource]?.kind, ended.steps);
            deps.say(`${step.resource}: not run, ${why}`);
            skipped.push({ resource: step.resource, why });
            stopAt(step);
          }
          continue;
        }

        // The run half: the template, then the state ahead of the spawn.
        if (resource === undefined) continue;
        const n = nextRunNumber(current.resources[step.resource]);
        const payload = await runPayloadOf(deps, current, resource, where, target);
        if ('refusal' in payload) {
          // Refused before its script starts: nothing of it was written.
          deps.say(`${step.resource}: not run, ${payload.refusal}`);
          codes.push(FAILED_EXIT);
          skipped.push({ resource: step.resource, why: payload.refusal });
          notWhole.set(step.resource, 'not run');
          stopAt(step);
          continue;
        }
        const templateFile = await deps.store.writeFile(
          where.organizationId,
          env,
          runTemplatePathOf(step.resource, n),
          `${JSON.stringify(payload.payload, null, 2)}\n`,
        );
        // Held to what its dry run counted, unless what it depends on ran first
        // in this apply: the dry run read the org before those records were
        // there, and a relation drawing them as existing parents counted none.
        const readTooEarly = resource.dependsOn.some((dep) => runThisApply.has(dep));
        // A users resource replaced converges from its last run known.
        const replacesRun =
          resource.kind === 'users' && step.action === 'replace' && inOneRun.has(step.resource)
            ? usersReplacesOf(current.resources[step.resource], where, deps).run
            : undefined;
        deps.say(`${step.resource}: run ${n} (${step.action})`);
        const outcome = await runResourceStep(deps, current, {
          resource,
          n,
          where,
          target,
          templateFile,
          dry: input.dryRuns[step.resource],
          readTooEarly,
          replace: step.action === 'replace' && inOneRun.has(step.resource),
          acceptAutomation:
            input.acceptAutomation ||
            resolved.checked.file.resources[step.resource]?.accept?.automation === true,
          acceptEmails: input.acceptEmails === true,
          acceptUserEmails: input.acceptUserEmails === true,
          acceptOtherMasking: input.acceptOtherMasking === true,
          ...(replacesRun !== undefined ? { replacesRun } : {}),
          signal: stop.signal,
        });
        current = outcome.state;
        wrote ||= outcome.wrote;
        // A masking writes over records the org holds, and creates none for
        // what depends on it to count.
        if (resource.kind !== 'mask') runThisApply.add(step.resource);
        const masking = outcome.masking;
        const ended =
          resource.kind === 'mask'
            ? maskEnd(
                outcome.code,
                masking,
                {
                  asked: resource.run.verify === true,
                  ...(outcome.verification !== undefined ? { found: outcome.verification } : {}),
                },
                target.alias,
              )
            : verifiedEnd(runEnd(outcome.code, outcome.count, outcome.planned), outcome.verified);
        const endedAt = await deps.orgNow();
        current = await deps.store.update(current, (s) =>
          stepEnded(s, {
            resource: step.resource,
            status: ended.status,
            run: {
              endedAt,
              exitCode: outcome.code,
              objects:
                masking !== undefined
                  ? masking.objects.map((object) => ({
                      objectApiName: object.object,
                      created: 0,
                      refused: object.refused,
                      masked: object.masked,
                      ...(object.nothingToMask !== undefined
                        ? { nothingToMask: object.nothingToMask }
                        : {}),
                    }))
                  : (outcome.count?.objects ?? []).map((object) => ({
                      objectApiName: object.object,
                      created: object.created,
                      refused: object.refused,
                    })),
              ...(outcome.summary !== undefined ? { summary: outcome.summary } : {}),
              ...(masking?.snapshotId !== undefined ? { snapshotId: masking.snapshotId } : {}),
            },
          }),
        );
        if (outcome.tookBackEarlier === true) {
          // The reload's purge, or a replay's again, took what the runs before
          // it created, and a users run converged holds what the one before
          // it held: no removal looks for them again.
          for (const earlier of current.resources[step.resource]?.runs ?? []) {
            if (earlier.n === n || earlier.takenBack === true) continue;
            current = await deps.store.update(current, (s) =>
              runTakenBack(s, step.resource, earlier.n),
            );
          }
        }
        const objects = resource.kind === 'mask' ? maskObjects(masking) : runObjects(outcome.count);
        // A masking that went through ends 1 for what its verification found,
        // which its verification says: no refusal of the run.
        const refusal = stepRefusalOf(
          outcome.verification !== undefined ? DONE_EXIT : outcome.code,
          outcome.answered,
          outcome.stderr,
        );
        results.push({
          resource: step.resource,
          action: step.action,
          phase: 'run',
          run: n,
          script: outcome.script,
          exitCode: outcome.code,
          status: ended.status,
          ...(outcome.summary !== undefined ? { summary: outcome.summary } : {}),
          objects,
          ...(outcome.answer !== undefined ? { answer: outcome.answer } : {}),
          ...(refusal !== undefined ? { refusal } : {}),
          // The resource's, said under its name. Put on its first object, a
          // seed's "Contact 4 lookup(s) that do not hold" read as Account's,
          // and took the place of what the org refused of Account.
          ...(ended.short !== undefined ? { reason: ended.short.slice(0, 4_000) } : {}),
          ...(masking?.notes ? { notes: masking.notes.map((note) => note.slice(0, 4_000)) } : {}),
          ...(masking?.snapshotId !== undefined ? { snapshot: masking.snapshotId } : {}),
          ...(outcome.verification !== undefined ? { verification: outcome.verification } : {}),
        });
        if (ended.short !== undefined) deps.say(`${step.resource}: ${ended.short}`);
        if (isStopCode(outcome.code)) {
          stoppedCode = outcome.code;
          deps.say(`${step.resource}: ${stoppedRunWords(resource.kind)}`);
          continue;
        }
        codes.push(ended.counts);
        // The verification of what it wrote is the apply's too: the stop left it unread.
        const unread = outcome.verified !== undefined && 'unread' in outcome.verified;
        cut ||= stoppedBy !== undefined && (unread || !wentThrough(outcome.code));
        if (ended.status !== 'applied') {
          notWhole.set(step.resource, ended.status);
        }
        if (ended.stops) stopAt(step);
      }
    } catch (err: unknown) {
      // A state that could not be written, a script that could not be
      // started: the apply stops there. What it wrote before, the state
      // names, and the exit says partial once anything was written.
      const why = `the apply stopped on an error: ${err instanceof Error ? err.message : String(err)}`;
      deps.say(why);
      codes.push(FAILED_EXIT);
      cut ||= stoppedBy !== undefined;
      for (const step of steps.slice(began)) skipped.push({ resource: step.resource, why });
    }

    // What the last apply's checkpoint holds is no longer the environment as
    // applied once this one wrote: a reset to it would take back what this
    // one wrote, and leave the state naming it.
    const stale = current.checkpoints?.after;
    const late = stoppedBy !== undefined && !cut && stoppedCode === undefined;
    if (wrote && stale !== undefined && (stoppedBy === undefined || late)) {
      const deleted = await deleteEnvCheckpoint(
        deps,
        { org, checkpoint: stale, why: 'taken before this apply wrote' },
        // A stop that cut no step does not keep an apply done from naming it no more.
        late ? new AbortController().signal : stop.signal,
      );
      checkpoints.push(deleted);
      current = await deps.store.update(current, (s) => withCheckpoint(s, 'after', undefined));
    }
    const whole = !cut && stoppedCode === undefined && worstExit(codes) === DONE_EXIT;
    if (afterTake !== undefined && whole && stoppedBy !== undefined) {
      cut = true;
      deps.say(
        `the checkpoint once applied, '${afterTake.name}', was not taken: the stop came before ` +
          'it. reset has nothing to rewind to until an apply takes it, which the next one does',
      );
    } else if (afterTake !== undefined && whole) {
      const taken = await takeEnvCheckpoint(
        deps,
        {
          org,
          step: 'after',
          name: afterTake.name,
          ...settings,
        },
        stop.signal,
      );
      checkpoints.push(taken.result);
      const id = taken.checkpoint;
      if (id !== undefined) {
        current = await deps.store.update(current, (s) => withCheckpoint(s, 'after', id));
      } else if (isStopCode(taken.result.exitCode)) {
        stoppedCode = taken.result.exitCode;
      } else {
        deps.say(
          `the checkpoint once applied, '${afterTake.name}', was not taken: reset has nothing to ` +
            'rewind to until an apply takes it, which the next one does',
        );
        codes.push(FAILED_EXIT);
      }
    }

    // After the checkpoint once applied, which it does not keep from being
    // taken: a colleague's record that stays for good would leave reset
    // nothing to rewind to.
    const left = personalDataLeft(results);
    if (left.length > 0) codes.push(PARTIAL_EXIT);

    const worst = worstExit(codes);
    const exitCode = verbExit(
      { by: stoppedBy, code: stoppedCode, cut },
      worst === FAILED_EXIT && wrote ? PARTIAL_EXIT : worst,
      'the apply',
      deps.say,
    );
    return {
      result: {
        plan,
        steps: results,
        ...(checkpoints.length > 0 ? { checkpoints } : {}),
        ...(skipped.length > 0 ? { skipped } : {}),
        ...(left.length > 0 ? { personalDataLeft: left } : {}),
        status: statusOf(exitCode),
        state: { serial: current.serial },
      },
      exitCode,
    };
  } finally {
    release();
    taken.lock.release();
  }
}

/** The lines the checkpoints of an apply or a destroy are said in. */
function checkpointResultLines(checkpoints: readonly EnvCheckpointStepResult[]): string[] {
  return checkpoints.map((step) => {
    const what =
      step.step === 'delete'
        ? `checkpoint ${step.checkpoint ?? ''} deleted`
        : `checkpoint ${step.step === 'before' ? 'before the first write' : 'once applied'}`;
    if (step.exitCode !== DONE_EXIT) {
      return `  ${what}: exit ${step.exitCode}, ${step.step === 'delete' ? 'kept' : 'not taken'}: ${step.refusal ?? ''}`;
    }
    return step.step === 'delete'
      ? `  ${what}`
      : `  ${what}: exit 0, taken ${step.checkpoint ?? ''}`;
  });
}

/** How long the link Salesforce mails to an address asked back is said to stay good. */
const ADDRESS_LINK_HOURS = 72;

/**
 * What a users step says: of a run, the users it set up, then each address
 * awaiting its owner's click, which Salesforce mailed; of a removal, the
 * assignments and memberships it deleted, the changes it put back — those
 * deletions among them —, and what it kept, each user named with why.
 */
export function usersStepLines(step: EnvStepResult): string[] {
  const head = `  ${step.resource} ${step.phase === 'run' ? 'run' : 'removal of run'} ${step.run}: exit ${step.exitCode}, ${step.status}`;
  if (step.phase === 'run') {
    const answer = usersApplyAnswerSchema.safeParse(step.answer);
    const lines: string[] = [];
    if (answer.success) {
      const setUp = answer.data.users.filter((user) => user.done.length > 0).length;
      const refused = usersOfRows(answer.data, isRefusal);
      const unanswered = usersOfRows(answer.data, (row) => row.unanswered === true);
      lines.push(
        `${head}  User ${setUp} set up${refused > 0 ? `, ${refused} refused` : ''}` +
          (unanswered > 0 ? `, ${unanswered} left without an answer` : ''),
      );
      if (answer.data.notReadBack !== undefined) {
        lines.push(
          `      ${step.resource}: its users were not read again once written ` +
            `(${answer.data.notReadBack}): plan again reads them`,
        );
      }
      if (answer.data.stopped !== undefined) {
        const left = answer.data.stopped.left.reduce((sum, { count }) => sum + count, 0);
        lines.push(
          `      ${step.resource}: its run stopped before its end (${answer.data.stopped.reason}), ` +
            (left > 0
              ? `${left} change(s) not written: apply again writes them`
              : unanswered > 0
                ? 'nothing left to send'
                : 'all written'),
        );
      }
      for (const user of answer.data.users) {
        if (user.address !== 'awaiting') continue;
        lines.push(
          `      ${user.username}: address awaiting its owner's confirmation — Salesforce sent ` +
            `the link to it; until it is clicked (${ADDRESS_LINK_HOURS} h), the address stays .invalid`,
        );
      }
    } else {
      lines.push(head);
    }
    if (step.refusal !== undefined) lines.push(`      ${step.refusal}`);
    if (step.reason !== undefined) lines.push(`      ${step.resource}: ${step.reason}`);
    for (const object of step.objects) {
      if (object.reason !== undefined) lines.push(`      ${object.object}: ${object.reason}`);
    }
    return lines;
  }
  const removal = step.answer as Partial<UsersRemovalAnswer> | undefined;
  // The assignments and memberships deleted, by object; then the users put
  // back, apart, by what of them: "N change(s) put back, the deletions among
  // them" counted both together, and said of users nothing it could name.
  const deleted = step.objects
    .map((object) => `${object.object} ${object.deleted} deleted`)
    .join('; ');
  const said = [deleted, usersPutBackWords(removal?.answer)].filter(Boolean);
  const lines = [`${head}${said.length > 0 ? `  ${said.join('; ')}` : ''}`];
  if (step.refusal !== undefined) lines.push(`      ${step.refusal}`);
  for (const kept of Array.isArray(removal?.kept) ? removal.kept : []) {
    lines.push(`      ${kept.username}: ${changeWords(kept.change)} kept, ${kept.why}`);
  }
  const cutShort = removal?.answer?.cutShort;
  if (cutShort !== undefined) lines.push(`      ${cutShort}`);
  const notKept = removal?.answer?.notKept;
  if (notKept !== undefined) {
    lines.push(`      the run's file could not say this removal (${notKept}): destroy again does`);
  }
  return lines;
}

/** What of a user a removal puts back, in the words of a count, in the order a removal writes them. */
const PUT_BACK: ReadonlyArray<readonly [UsersChange['what'], string]> = [
  ['frozen', 'freeze(s)'],
  ['active', 'activation(s)'],
  ['profile', 'profile(s)'],
];

/**
 * The users a removal put back, and per kind what of them — a freeze, an
 * activation, a profile —, or nothing when it put none back: its accesses,
 * deleted, are counted by object beside. An address is never put back.
 */
function usersPutBackWords(answer: unknown): string {
  const read = usersRemoveAnswerSchema.safeParse(answer);
  if (!read.success) return '';
  const kinds = new Set(PUT_BACK.map(([what]) => what));
  const users = read.data.users.filter((user) =>
    user.undone.some((change) => kinds.has(change.what)),
  );
  if (users.length === 0) return '';
  const counts = PUT_BACK.flatMap(([what, words]) => {
    const n = users.reduce(
      (sum, user) => sum + user.undone.filter((change) => change.what === what).length,
      0,
    );
    return n > 0 ? [`${n} ${words}`] : [];
  });
  return `User ${users.length} put back: ${counts.join(', ')}`;
}

/** What a replay's run says: per object what it created, then whose records kept their owner. */
function replayStepLines(step: EnvStepResult): string[] {
  const created = step.objects.map((object) => `${object.object} ${object.created}`).join(', ');
  const refused = step.objects.reduce((sum, object) => sum + object.refused, 0);
  const owners = (
    step.answer as { replay?: { owners?: { kept?: unknown; toRunningUser?: unknown } } } | undefined
  )?.replay?.owners;
  const kept = typeof owners?.kept === 'number' ? owners.kept : undefined;
  const toYou = typeof owners?.toRunningUser === 'number' ? owners.toRunningUser : undefined;
  const said =
    (created !== '' ? `${created} created` : '') +
    (refused > 0 ? `, ${refused} refused` : '') +
    (kept !== undefined && toYou !== undefined
      ? `; ${kept} records kept their owner, ${toYou} went to you`
      : '');
  const lines = [
    `  ${step.resource} replay ${step.run}: exit ${step.exitCode}, ${step.status}` +
      (said !== '' ? `  ${said}` : ''),
  ];
  if (step.refusal !== undefined) lines.push(`      ${step.refusal}`);
  if (step.reason !== undefined) lines.push(`      ${step.resource}: ${step.reason}`);
  for (const object of step.objects) {
    if (object.reason !== undefined) lines.push(`      ${object.object}: ${object.reason}`);
  }
  lines.push(
    ...loadNoteLines(
      (step.answer as { result?: unknown } | undefined)?.result,
      CHOOSE_VALUE.replayOfEnvironment,
    ),
  );
  return lines;
}

/**
 * The lines an apply or a destroy ends with; `said`, what came after its
 * steps — the audits, the handoff note —, before the last. `destroyLine`, the
 * line that deletes the environment, is named by an apply stopped part way.
 */
export function runResultLines(
  result: EnvRunResult,
  verb: 'apply' | 'destroy',
  said: readonly string[] = [],
  destroyLine?: string,
): string[] {
  const lines: string[] = [''];
  for (const step of result.steps) {
    if (step.script === USERS_SCRIPT) {
      lines.push(...usersStepLines(step));
      continue;
    }
    if (step.script === REPLAY_SCRIPT && step.phase === 'run') {
      lines.push(...replayStepLines(step));
      continue;
    }
    // A masking writes over records, and its destroy leaves them masked.
    if (step.script === 'sandforge-dataops') {
      const masked = step.objects
        .map((object) =>
          step.phase === 'run'
            ? `${object.object} ${object.masked ?? 0} masked` +
              (object.nothingToMask ? `, ${object.nothingToMask} with nothing to mask` : '') +
              (object.refused > 0 ? `, ${object.refused} refused` : '')
            : `${object.object} ${object.masked ?? 0} left masked`,
        )
        .join('; ');
      lines.push(
        `  ${step.resource} ${step.phase === 'run' ? `masking ${step.run}: exit ${step.exitCode}` : 'store deleted'}, ` +
          `${step.status}${masked ? `  ${masked}` : ''}`,
      );
      if (step.refusal !== undefined) lines.push(`      ${step.refusal}`);
      if (step.reason !== undefined) lines.push(`      ${step.resource}: ${step.reason}`);
      for (const note of step.notes ?? []) lines.push(`      ${step.resource}: ${note}`);
      if (step.snapshot !== undefined) {
        lines.push(
          `      ${step.resource}: snapshot ${step.snapshot} of the values it wrote over, taken ` +
            'first, kept on this machine until destroy deletes it',
        );
      }
      for (const object of step.objects) {
        if (object.reason !== undefined) lines.push(`      ${object.object}: ${object.reason}`);
      }
      continue;
    }
    const counts = step.objects
      .map((object) =>
        step.phase === 'run'
          ? `${object.object} ${object.created} created${object.refused > 0 ? `, ${object.refused} refused` : ''}`
          : `${object.object} ${object.deleted} deleted${object.kept > 0 ? `, ${object.kept} kept` : ''}`,
      )
      .join('; ');
    lines.push(
      `  ${step.resource} ${step.phase === 'run' ? 'run' : 'removal of run'} ${step.run}: ` +
        `exit ${step.exitCode}, ${step.status}${counts ? `  ${counts}` : ''}`,
    );
    // The script's own words, as it refused or failed the step.
    if (step.refusal !== undefined) lines.push(`      ${step.refusal}`);
    if (step.reason !== undefined) lines.push(`      ${step.resource}: ${step.reason}`);
    for (const object of step.objects) {
      if (object.reason !== undefined) lines.push(`      ${object.object}: ${object.reason}`);
    }
    // How a limit made a seed cut its calls: no error, kept in its answer
    // apart from what the org refused, and said under it.
    if (step.script === 'sandforge-seed' && step.phase === 'run') {
      lines.push(...seedNoteLines(step.answer));
    }
    // The fields a clone's records went without, which ends with 0.
    if (step.script === FORGE_SCRIPT && step.phase === 'run') {
      lines.push(...forgeFieldLines(step.answer));
    }
    // The real addresses a dataset holds, and the picklists the load filled.
    if (step.script === FROZEN_SCRIPT && step.phase === 'run') {
      lines.push(...frozenNoteLines(step.answer));
    }
  }
  for (const skip of result.skipped ?? []) lines.push(`  ${skip.resource}: not run, ${skip.why}`);
  for (const left of result.personalDataLeft ?? []) {
    lines.push(`  ${left.resource}: ${left.message}`);
  }
  lines.push(...checkpointResultLines(result.checkpoints ?? []));
  // Each refusal on its line, its code named, as every script's run says its own.
  const refusals = refusalsOfRun(result);
  for (const refusal of refusals) lines.push(refusedLine(refusal));
  if (result.refusal !== undefined && refusals.length === 0) {
    lines.push(`${verb} refused: ${result.refusal}`);
  }
  lines.push(...said);
  if (destroyLine !== undefined) lines.push(...leftPartWayLines(result, destroyLine));
  lines.push(`${verb}: ${result.status}; state serial ${result.state.serial}`);
  return lines;
}
