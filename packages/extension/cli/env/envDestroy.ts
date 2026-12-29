/**
 * Taking an environment back from an org: each resource's own removal, the
 * last applied first, into the recycle bin.
 *
 * Every resource the state holds is taken back through the script that
 * wrote it — `sandforge-seed --remove … --json`, from the summary its run
 * printed, or from its run file for a run stopped before it printed one;
 * `sandforge-clone --remove … --json`, from the summary its run wrote as it
 * went — each before the resources it depended on when it was applied: the removal
 * keeps a record while records that stay hang from it, so taking the
 * accounts back before the contacts under them would keep every account.
 *
 * What a removal cannot take back is named, and the destroy exits 3, the
 * state kept with what is left for the next destroy:
 *
 * - records others changed since the apply, kept unless `--include-changed`,
 *   which takes them, and what was created under them since;
 * - records that stay because records of the org depend on them;
 * - what the org's automation created as the records went in, unless
 *   `--sweep` takes it: what the run's user created tied to the run's
 *   records — under them, pointed at by them, or hanging from those —
 *   within a minute of them. What came later, or is tied to nothing of the
 *   run, is listed and kept;
 * - what the platform does not take back: a person's contact apart from its
 *   account, a lead converted since, a contract activated since.
 *
 * Each removal tells its sweep what ties a record to its run as the panel's
 * does — the other runs of this machine in its window, what an earlier sweep
 * of it found made for it, beside its summary — so the destroy passes the
 * same ties without a word of its own: the environment's other resources,
 * applied one after another by the same user, are runs of this machine whose
 * clones keep their journals, and seeds their files, in the journal folder.
 * Their records are never swept as the automation's of the one before. A
 * Frozen load is not among those runs: its mapping lives in its dataset's
 * store, and the panel's handler its removal goes through tells its own.
 *
 * A removal refused before it deletes — the org runs automation as records
 * go and the line gave no `--accept-automation`, a user who may not delete
 * some objects — stops the destroy there, before the resources that
 * resource depended on: their records would be kept for it anyway. Once
 * every resource is taken back whole, the state stays, every resource in it
 * destroyed: the next apply creates them again. Deleted, it left the next
 * apply to a Developer Edition org or a sandbox with no state, refused
 * without --accept-no-state as if a cache had been lost: a pipeline that
 * destroys after each run gave the flag every time, and the refusal kept
 * nothing apart.
 *
 * A mask resource is never unmasked: its DataOps store is deleted, its
 * snapshots with it — the only copy of the values its masking wrote over —,
 * and its records stay as they are. Putting values back was the person's own
 * act, before (`kinds/mask.ts`).
 *
 * A destroy is not undone as a whole: children deleted before their parent
 * cannot come back with it from the recycle bin. It is undone by applying
 * again.
 *
 * Once every resource is taken back, the environment's checkpoints are
 * deleted from this machine: they hold the org's values in clear, and there
 * is nothing of the environment left to rewind. A destroy that left records
 * keeps them, for the destroy that takes the rest.
 */

import type {
  EnvCheckpointStepResult,
  EnvPlan,
  EnvResourceKind,
  EnvRunResult,
  EnvState,
  EnvStepResult,
} from '@sandforge/shared';
import { DONE_EXIT, FAILED_EXIT, PARTIAL_EXIT, worstExit } from '../exitCodes.js';
import { onStopSignal, type StopSignal } from '../stopSignals.js';
import { checkpointsOfState, deleteEnvCheckpoint, withCheckpoint } from './envCheckpoints.js';
import type { EnvFileResolved } from './envFile.js';
import {
  checkpointActRefusal,
  lockRefusal,
  STATE_MOVED,
  stateRefusal,
  type EnvTarget,
} from './envGuards.js';
import { acquireEnvLock, checkpointLockRefusal } from './envLock.js';
import { liveResources, removalOrder } from './envPlan.js';
import {
  isStopCode,
  removeResource,
  statusOf,
  type EnvRunOutcome,
  type EnvStepDeps,
} from './envApply.js';
import { forgetWhatResetsGaveBack } from './envGivenBack.js';
import { EnvStateError } from './envState.js';
import { verbExit, wentThrough } from './envStop.js';
import { envRunsKept } from './envRecover.js';
import { commandOf } from '../invocation.js';

/** What a destroy is given beside its plan. */
export interface EnvDestroyInput {
  /** What it would take back, as the plan of the destruction says it. */
  plan: EnvPlan;
  resolved: EnvFileResolved;
  target: EnvTarget;
  /** The state as the plan read it; undefined when there was none. */
  state: EnvState | undefined;
  /** Take also the records changed since apply, and what was created under them since. */
  includeChanged: boolean;
  /** Take also what the org's automation created during each run, as its user. */
  sweep: boolean;
  /** Delete although the org runs automation as records go. */
  acceptAutomation: boolean;
}

/**
 * What a destroy that took every resource back says it took, by the kinds of
 * its resources. A users resource creates no record: an environment of users
 * alone was said "every record of it taken back", of records it never had,
 * and its users went unnamed. A masking wrote over records the org held:
 * those stay as they are, masked. An address asked back is never put back.
 */
export function takenBackLine(
  env: string,
  alias: string,
  kinds: readonly EnvResourceKind[],
): string {
  const users = kinds.includes('users');
  const masked = kinds.includes('mask') ? ', and what it masked left masked' : '';
  const kept = ': the state keeps it as destroyed';
  if (users && kinds.every((kind) => kind === 'users' || kind === 'mask')) {
    return (
      `${env} is taken back from ${alias}, the assignments and memberships it created deleted ` +
      `and each user put back as it was, but for an address asked back${masked}${kept}, and ` +
      'the next apply sets them up again'
    );
  }
  return (
    `every record of ${env} is taken back from ${alias}` +
    `${users ? ', each user put back as it was but for an address asked back' : ''}` +
    `${masked}${kept}, and the next apply creates it again`
  );
}

/** The order a destroy takes a state's resources back in: the last applied first. */
export function destroyOrder(state: EnvState | undefined): string[] {
  return removalOrder(
    state,
    liveResources(state).map(([name]) => name),
  );
}

/**
 * Take back every resource the state holds: see the module's comment. With
 * no state, or one whose resources were all taken back, nothing is reached:
 * the state, if any, is deleted.
 */
export async function destroyEnvironment(
  deps: EnvStepDeps,
  input: EnvDestroyInput,
): Promise<EnvRunOutcome> {
  const { plan, target, resolved } = input;
  const env = resolved.checked.file.name;
  /** Refused before its first step, under the codes of what refused it where they are known. */
  const refused = (refusal: string, codes: readonly string[] = []): EnvRunOutcome => ({
    result: {
      plan,
      steps: [],
      status: 'failure',
      refusal,
      ...(codes.length > 0 ? { refusalCodes: [...codes] } : {}),
      state: { serial: input.state?.serial ?? 0 },
    },
    exitCode: FAILED_EXIT,
  });
  if (input.state === undefined) {
    // "There is nothing to take back", exit 0, was said with the records of
    // an apply still in the org, its state lost with a cache the job did not
    // restore: the runs the journal directory keeps rebuild it.
    const kept = await envRunsKept(deps, { resolved, target });
    if (kept !== 'none' && kept !== 'kept') {
      return refused(
        `This machine keeps no state of ${env} on ${target.alias}, and whether it keeps runs of ` +
          `it is not known: ${kept.unread}. The records of an apply may still be in the org, and ` +
          'destroy reaches only what a state names. Make it readable, then destroy again. ' +
          'Nothing was deleted.',
        ['NO_STATE'],
      );
    }
    if (kept === 'kept') {
      return refused(
        `This machine keeps no state of ${env} on ${target.alias}, but keeps runs of it: the ` +
          'records they wrote are still in the org, and destroy reaches only what a state ' +
          `names. "${commandOf('env')} state recover --file <file> --org ${target.alias}" ` +
          'rebuilds the state from them; then destroy again. Nothing was deleted.',
        ['NO_STATE'],
      );
    }
    deps.say(
      `this machine keeps no state of ${env} on ${target.alias}, nor any run of it: nothing ` +
        'applied from here is left to take back. Records an apply from another machine or a CI ' +
        'job left are not known here: restore its journal directory (SANDFORGE_JOURNAL_DIR), ' +
        'then destroy again',
    );
    return {
      result: { plan, steps: [], status: 'success', state: { serial: 0 } },
      exitCode: DONE_EXIT,
    };
  }
  if (plan.refusal !== undefined) return refused(plan.refusal, plan.refusalCodes);
  const order = destroyOrder(input.state);

  const taken = acquireEnvLock(
    deps.locksDir,
    target.organizationId,
    { operation: 'destroy', env, alias: target.alias },
    deps.lockOptions,
  );
  if ('busy' in taken) {
    const busy = lockRefusal(taken.busy);
    return refused(busy.message, [busy.code]);
  }
  const stop = new AbortController();
  let stoppedBy: StopSignal | undefined;
  const release = (deps.onStop ?? onStopSignal)((signal) => {
    stoppedBy = signal;
    deps.say(
      `\nstopped by ${signal}: the removal under way stops before its next call to the org; ` +
        'destroy again takes up from the state',
    );
    stop.abort();
  });
  try {
    let current: EnvState;
    try {
      const read = await deps.store.read(target.organizationId, env);
      if (
        read === undefined ||
        read.serial !== input.state.serial ||
        read.lineage !== input.state.lineage
      ) {
        return refused(
          `The state of ${env} on ${target.alias} changed since the plan of the destruction ` +
            '(another apply or destroy ran, or a cache put back another state). Nothing was ' +
            'deleted: run destroy again.',
          [STATE_MOVED],
        );
      }
      current = read;
    } catch (err: unknown) {
      if (err instanceof EnvStateError) return refused(err.message, [stateRefusal(err).code]);
      throw err;
    }

    const steps: EnvStepResult[] = [];
    const skipped: Array<{ resource: string; why: string }> = [];
    const codes: number[] = [];
    let wrote = false;
    let stoppedCode: number | undefined;
    let stoppedAt: number | undefined;
    /** Whether the signal this destroy heard left something of it undone (`envStop.ts`). */
    let cut = false;
    for (const [index, resource] of order.entries()) {
      if (stoppedBy !== undefined || stoppedCode !== undefined) {
        cut = true;
        stoppedAt ??= index;
        break;
      }
      const busy = checkpointLockRefusal(deps.locksDir, target.organizationId, deps.lockOptions);
      if (busy !== undefined) {
        deps.say(checkpointActRefusal(busy).message);
        codes.push(FAILED_EXIT);
        stoppedAt = index;
        break;
      }
      const accept =
        input.acceptAutomation ||
        resolved.checked.file.resources[resource]?.accept?.automation === true;
      const ended = await removeResource(
        deps,
        current,
        {
          resource,
          action: 'delete',
          target,
          includeChanged: input.includeChanged,
          sweep: input.sweep,
          acceptAutomation: accept,
          ends: { whole: 'destroyed', left: 'partial' },
        },
        stop.signal,
      );
      current = ended.state;
      steps.push(...ended.steps);
      wrote ||= ended.wrote;
      if (isStopCode(ended.code)) {
        stoppedCode = ended.code;
        stoppedAt = index + 1;
        break;
      }
      codes.push(ended.code);
      cut ||= stoppedBy !== undefined && !wentThrough(ended.code);
      // Refused or failed: the resources it depended on would keep their
      // records for it.
      if (ended.code !== DONE_EXIT && ended.code !== PARTIAL_EXIT) {
        stoppedAt = index + 1;
        break;
      }
    }
    for (const resource of stoppedAt !== undefined ? order.slice(stoppedAt) : []) {
      skipped.push({
        resource,
        why:
          stoppedBy !== undefined || stoppedCode !== undefined
            ? 'the destroy was stopped before it'
            : 'a removal before it was refused or failed: its records would be kept for it',
      });
    }

    const whole = Object.values(current.resources).every((r) => r.status === 'destroyed');
    const checkpoints: EnvCheckpointStepResult[] = [];
    if (whole && stoppedAt === undefined) {
      deps.say(
        takenBackLine(
          env,
          target.alias,
          Object.values(current.resources).map((r) => r.kind),
        ),
      );
      await forgetWhatResetsGaveBack(deps.store, {
        organizationId: target.organizationId,
        env,
      });
      // Kept by a rewind of the org under way, it stays named: the next destroy deletes it.
      for (const { step, checkpoint } of checkpointsOfState(current)) {
        const deleted = await deleteEnvCheckpoint(
          deps,
          {
            org: { alias: target.alias, kind: target.kind },
            checkpoint,
            why: 'the environment it was taken of is taken back',
          },
          stop.signal,
        );
        checkpoints.push(deleted);
        cut ||= stoppedBy !== undefined && deleted.exitCode !== DONE_EXIT;
        if (deleted.exitCode === DONE_EXIT) {
          current = await deps.store.update(current, (s) => withCheckpoint(s, step, undefined));
        }
      }
    }
    const worst = worstExit(codes);
    const exitCode = verbExit(
      { by: stoppedBy, code: stoppedCode, cut },
      worst === FAILED_EXIT && wrote ? PARTIAL_EXIT : worst,
      'the destroy',
      deps.say,
    );
    const result: EnvRunResult = {
      plan,
      steps,
      ...(checkpoints.length > 0 ? { checkpoints } : {}),
      ...(skipped.length > 0 ? { skipped } : {}),
      status: statusOf(exitCode),
      state: { serial: current.serial },
    };
    return { result, exitCode };
  } finally {
    release();
    taken.lock.release();
  }
}
