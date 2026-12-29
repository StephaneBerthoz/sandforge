import type {
  ConditionSourceDefect,
  PipelineStep,
  PipelineStepResult,
  PipelineStepType,
} from '@sandforge/shared';
import {
  conditionSourceDefect,
  isPipelineStepType,
  isRetiredPipelineStepType,
} from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { inItsOwnRun, stopsThisRun } from '../../core/engine/runStop.js';
import { conditionDefect, evaluateCondition } from './ConditionalRouter.js';

/** Runtime context passed to step handlers during execution */
export interface StepContext {
  /**
   * The run's variables: the pipeline's defaults, with the values the run was
   * given over them, and the values the steps before this one handed on.
   */
  variables: Record<string, string>;
  previousResults: PipelineStepResult[];
  pipelineId: string;
  /** The pipeline's name, for a step that tells the user something about the run. */
  pipelineName?: string;
  runId: string;
  /**
   * Aborted when the run is cancelled or outlives its time budget. A step that
   * waits stops waiting then, so a run given up on does not carry on.
   */
  signal?: AbortSignal;
}

/** Function signature for a step handler that executes a specific step type */
export type StepHandler = (step: PipelineStep, context: StepContext) => Promise<PipelineStepResult>;

/**
 * Where a step sits in its pipeline, for a check that reads more than the
 * step: a Condition needs a step before it that hands on the value it tests,
 * and a Sync step whose target Production Guard asks about needs an Approval
 * step before it.
 */
export interface StepCheckContext {
  /** Every step of the pipeline, in order. */
  steps: readonly PipelineStep[];
  /** Where the step checked sits in `steps`. */
  index: number;
  /** The names of the variables the pipeline declares. */
  declared: ReadonlySet<string>;
}

/**
 * Reads a step's configuration before anything runs, and says what keeps the
 * step from doing its work — or nothing when it can run. Without `context`
 * the step is checked on its own, as the executor does as it runs it: what
 * depends on the steps around it was checked before the run started.
 */
export type StepCheck = (step: PipelineStep, context?: StepCheckContext) => string | undefined;

/**
 * The longest wait a Delay step accepts: 24 days. A timer holds little more —
 * past 2^31 - 1 ms Node fires it after 1 ms — and a longer delay would report
 * the whole wait having waited for none of it.
 */
const MAX_DELAY_MS = 24 * 24 * 60 * 60 * 1000;

/**
 * The longest timeout a step accepts, the same 24 days: a timeout is a timer
 * too. One set past 2^31 - 1 ms fired after 1 ms, so a step given a month to
 * finish was timed out as it started, and every retry with it. Refused before
 * the run rather than clamped: a clamped timeout would stop a step sooner than
 * its configuration says, and nothing would tell the reader why.
 */
const MAX_TIMEOUT_MS = MAX_DELAY_MS;

/**
 * What a step handler throws when the work it started was cancelled rather
 * than failed: a Backup whose snapshot was cancelled from Live Operations,
 * which is not the run's own cancel. A cancel is not transient, so the step is
 * not tried again: a retry would take the snapshot the person has just
 * stopped. The run ends cancelled with it.
 */
export class StepCancelledError extends Error {
  constructor(
    message: string,
    /** What the step had done when it was stopped, as its result would carry it. */
    readonly output?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'StepCancelledError';
  }
}

/**
 * How long a step whose run was stopped is waited for once its handler is
 * told: a write call under way comes back, and its run records what it wrote
 * and lets go of what it holds. A run's stop ended the step at once, and a
 * command line ended with it while a Seed's batch was unanswered: two records
 * in the org, no audit entry, nothing to take them back by. A handler that
 * ignores its signal holds the run no longer than this.
 */
export const STOP_SETTLE_MS = 30_000;

/** How `work` settled within `ms`, or undefined when it had not. */
function settledWithin<T>(
  work: Promise<T>,
  ms: number,
): Promise<{ value: T } | { thrown: unknown } | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve({ value });
      },
      (thrown: unknown) => {
        clearTimeout(timer);
        resolve({ thrown });
      },
    );
  });
}

/**
 * What a step handler throws when it failed in a way the next try may not
 * meet, with the result it would have given: a Pre-check whose reading the
 * org did not answer. The step is tried again while it has retries, and once
 * they are spent its last result is the step's, with what it read, where a
 * failed result was never tried again whatever the step's retries said.
 */
export class RetryableStepFailure extends Error {
  constructor(readonly result: PipelineStepResult) {
    super(result.error ?? `Step "${result.stepName}" failed.`);
    this.name = 'RetryableStepFailure';
  }
}

/**
 * How one try at a step ended: with the handler's own result, or with the
 * reason it did not give one. `stopped` marks a try the run stopped, or whose
 * work was cancelled (see {@link StepCancelledError}), which no retry follows;
 * `failure`, the result of a {@link RetryableStepFailure}.
 */
type Attempt =
  | { result: PipelineStepResult }
  | {
      error: string;
      stopped?: boolean;
      failure?: PipelineStepResult;
      /** What a stopped step had done, from its handler's own ending. */
      output?: Record<string, unknown>;
    };

/**
 * What a step given up on before its handler ended adds when it was set to
 * mute its org: the handler gives the automation back as it ends, which
 * nobody saw it do, and a command line that ends first leaves it muted.
 */
function muteLeftWords(step: PipelineStep): string {
  if (step.config['muteAutomation'] !== true) return '';
  return (
    ' It was set to mute the automation of its org, which may still be muted: once the step has ' +
    'ended, sandforge audit --left --release-mute --org <alias> gives it back, as the next run ' +
    'that mutes that org does.'
  );
}

/** What a try settles with when its signal aborts before the handler answers. */
const STOPPED: unique symbol = Symbol('stopped');

/**
 * Creates a successful step result for the given step.
 * @param step - The step that completed
 * @param output - Optional output data
 * @param startTime - ISO string of when the step started
 * @param summary - What the step did, for the run history
 */
function createSuccessResult(
  step: PipelineStep,
  output: Record<string, unknown>,
  startTime: string,
  summary: string,
): PipelineStepResult {
  const endTime = new Date().toISOString();
  return {
    stepId: step.id,
    stepName: step.name,
    stepType: step.type,
    status: 'completed',
    output,
    summary,
    startTime,
    endTime,
    duration: new Date(endTime).getTime() - new Date(startTime).getTime(),
  };
}

/**
 * Creates a failed step result for the given step.
 * @param step - The step that failed
 * @param error - Error message
 * @param startTime - ISO string of when the step started
 */
function createFailureResult(
  step: PipelineStep,
  error: string,
  startTime: string,
): PipelineStepResult {
  const endTime = new Date().toISOString();
  return {
    stepId: step.id,
    stepName: step.name,
    stepType: step.type,
    status: 'failed',
    error,
    startTime,
    endTime,
    duration: new Date(endTime).getTime() - new Date(startTime).getTime(),
  };
}

/**
 * The step types no pipeline runs: Restore and Delete write to an org with
 * no run of their own to bound them, and run from their own pages, where
 * Production Guard asks first.
 */
const PAGE_ONLY_STEP_TYPES: ReadonlySet<PipelineStepType> = new Set(['restore', 'delete']);

/**
 * Why a step whose type has no handler is refused. A type SandForge no longer
 * has says so, and what to do: it will not run in a later release either. So
 * does a type this release does not have at all: a later release, or a hand,
 * wrote it. Restore and Delete say where they run: no release to come runs
 * them in a pipeline, which the palette and Help already said.
 */
function notRunnable(step: PipelineStep): string {
  if (PAGE_ONLY_STEP_TYPES.has(step.type)) {
    return (
      `Step "${step.name}" is a ${step.type} step: Restore and Delete write to an org and run ` +
      'only from their own pages (DataOps); remove it from the pipeline.'
    );
  }
  if (isRetiredPipelineStepType(step.type)) {
    return `Step "${step.name}" is a ${String(step.type)} step, which SandForge no longer supports: remove it from the pipeline.`;
  }
  if (!isPipelineStepType(step.type)) {
    return (
      `Step "${step.name}" is a "${String(step.type)}" step, a step type this release of ` +
      'SandForge does not have: the pipeline was saved by a later release, or written by hand. ' +
      'Remove the step, or update SandForge.'
    );
  }
  return `Step "${step.name}" is a ${String(step.type)} step, and this step type cannot run in a pipeline yet.`;
}

/**
 * Why `step`'s timeout cannot be kept, or undefined when it can: a timeout
 * that is not a number, or one longer than a timer holds. A timeout of 0 or
 * less sets no timeout, as it always has.
 */
function timeoutProblem(step: PipelineStep): string | undefined {
  const { timeout } = step;
  if (timeout === undefined) return undefined;
  if (typeof timeout !== 'number' || !Number.isFinite(timeout)) {
    return `Step "${step.name}" has a timeout that is not a number of milliseconds: ${JSON.stringify(timeout)}.`;
  }
  if (timeout > MAX_TIMEOUT_MS) {
    return `Step "${step.name}" has a timeout of ${timeout} ms, longer than a step can be given: set at most 24 days (${MAX_TIMEOUT_MS} ms).`;
  }
  return undefined;
}

/**
 * How long a Delay step waits, in milliseconds, or undefined when it names no
 * usable duration. The Step Config Panel writes `seconds`; `durationMs` is the
 * key the step library declares.
 */
export function delayMs(config: Record<string, unknown>): number | undefined {
  const seconds = config['seconds'];
  const ms = seconds === undefined ? config['durationMs'] : seconds;
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return undefined;
  const total = seconds === undefined ? ms : ms * 1000;
  return total <= MAX_DELAY_MS ? total : undefined;
}

/** Seconds as a step says them: whole, or to a tenth. */
function secondsWords(ms: number): string {
  return String(Math.round(ms / 100) / 10);
}

/**
 * What a Delay says of its wait: how long it really held, measured on the
 * wall clock, and past a margin of 5 s or a hundredth of the wait, how much
 * longer than asked, and what may account for it. A timer runs on the
 * machine's own clock: one that sleeps during the wait — a laptop closed, a
 * virtual machine paused — holds it longer, and so does a clock slower than
 * the wall's. A Delay of 7 500 s held 7 830.8 s and said "Waited 7500 s.";
 * another held 7 811.3 s on a virtual machine that never slept, whose clock
 * ran 4.6 % slow, and said the machine may have slept.
 *
 * @param askedMs - The wait the step asked for.
 * @param heldMs - What the wall clock measured from its start to its end.
 */
export function waitedWords(askedMs: number, heldMs: number): string {
  // A clock set back during the wait measures less than the timer held.
  const held = Math.max(askedMs, heldMs);
  const over = held - askedMs;
  if (over <= Math.max(5_000, askedMs / 100)) return `Waited ${secondsWords(held)} s.`;
  return (
    `Waited ${secondsWords(held)} s by the wall clock, ${secondsWords(over)} s more than the ` +
    `${secondsWords(askedMs)} s asked: the machine's clock or a sleep may account for it.`
  );
}

/**
 * A Delay step with no duration used to wait 0 ms and report the wait done:
 * the panel writes `seconds` and the handler only read `durationMs`, so every
 * delay configured in the UI was skipped and called complete.
 */
function checkDelay(step: PipelineStep): string | undefined {
  if (step.config['seconds'] === undefined && step.config['durationMs'] === undefined) {
    return `Delay step "${step.name}" has no duration: set how many seconds it waits.`;
  }
  if (delayMs(step.config) === undefined) {
    return `Delay step "${step.name}" has no usable duration: set a number of seconds, from 0 up to 24 days.`;
  }
  return undefined;
}

/** Why nothing before a Condition step hands on the value it tests, in a sentence. */
function sourceProblem(step: PipelineStep, field: string, defect: ConditionSourceDefect): string {
  const who = `Condition step "${step.name}"`;
  switch (defect) {
    case 'noEarlierStep':
      return `${who} tests how the previous step went, and no step comes before it.`;
    case 'noCompare':
      return `${who} tests how many differences a comparison found, and no Compare step comes before it.`;
    case 'noPrecheck':
      return `${who} tests ${field}, which a Pre-check hands on, and no Pre-check before it takes that reading.`;
  }
}

/**
 * A Condition step with nothing to evaluate used to report its condition met.
 * An operator outside the list evaluated to false, which read as a real answer.
 */
function conditionProblem(step: PipelineStep): string | undefined {
  const condition = step.condition;
  if (!condition || typeof condition.field !== 'string' || condition.field.trim() === '') {
    return `Condition step "${step.name}" has no condition to evaluate.`;
  }
  const defect = conditionDefect(condition);
  return defect === undefined ? undefined : `Condition step "${step.name}" ${defect}.`;
}

/**
 * Before the run, the condition itself (see {@link conditionProblem}), and a
 * step before it that hands on the value it tests: one that tested the
 * differences a Compare found, with no Compare before it, was refused only
 * once the run reached it, after the steps before it had run.
 */
function checkCondition(step: PipelineStep, context?: StepCheckContext): string | undefined {
  const problem = conditionProblem(step);
  if (problem !== undefined || !step.condition || !context) return problem;
  const condition = step.condition;
  const source = conditionSourceDefect(
    condition,
    context.steps.slice(0, context.index),
    context.declared,
  );
  return source === undefined ? undefined : sourceProblem(step, condition.field, source);
}

/**
 * Resolves true once `ms` have passed, or false as soon as `signal` aborts.
 * @param ms - How long to wait
 * @param signal - Stops the wait early when aborted
 */
function wait(ms: number, signal: AbortSignal | undefined): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Executes individual pipeline steps by dispatching to registered handlers.
 *
 * Only the step types with a handler run. Every other type is refused with the
 * reason, never answered with a success: a pipeline that records "completed"
 * when nothing happened is a history a user trusts and moves on from. Handles
 * timeouts and retry logic.
 */
export class StepExecutor {
  private readonly handlers: Map<PipelineStepType, StepHandler> = new Map();
  private readonly checks: Map<PipelineStepType, StepCheck> = new Map();

  constructor() {
    this.registerDefaults();
  }

  /**
   * Execute a pipeline step within the given context.
   * Applies timeout and retry logic as configured on the step. A step that
   * cannot run fails at once, without retries: nothing about it is transient.
   * A step someone stopped, by stopping its run or cancelling its work, is
   * not tried again either: its status is `stopped`, where it read as a step
   * that had failed, and its run ends cancelled. A Backup cancelled from Live
   * Operations used to be tried again, and each retry took a new snapshot.
   *
   * A step's timeout stops the step, not only the wait for it. It used to give
   * up on the step and leave it running: the result said the step had timed
   * out while a Delay went on waiting, and a retry started a second wait beside
   * the first. See {@link attempt}.
   * @param step - The step to execute
   * @param context - Runtime context with variables and previous results
   * @returns The result of executing the step
   */
  async execute(step: PipelineStep, context: StepContext): Promise<PipelineStepResult> {
    const startTime = new Date().toISOString();
    const refusal = this.check(step);
    if (refusal) {
      return createFailureResult(step, refusal, startTime);
    }

    const handler = this.getExecutor(step.type);
    const maxRetries = step.retries ?? 0;
    let lastError = '';
    let lastFailure: PipelineStepResult | undefined;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const outcome = await this.attempt(handler, step, context);
      if ('result' in outcome) {
        return outcome.result;
      }
      if (outcome.stopped) {
        return {
          ...createFailureResult(step, outcome.error, startTime),
          status: 'stopped',
          ...(outcome.output !== undefined ? { output: outcome.output } : {}),
        };
      }
      lastError = outcome.error;
      lastFailure = outcome.failure;
    }

    return lastFailure ?? createFailureResult(step, lastError, startTime);
  }

  /**
   * One try at `step`. The handler runs under a signal of its own, which the
   * run's signal and the step's timeout both abort, and the try ends as soon as
   * that signal aborts, whatever the handler does with it: a handler that
   * ignores its signal cannot hold the run, or the next try, after the step
   * has been given up on. Nothing the try set up — its timer, its listener on
   * the run — outlives it.
   * @param handler - The handler of the step's type
   * @param step - The step to try
   * @param context - The run's context; its signal stops the try
   */
  private async attempt(
    handler: StepHandler,
    step: PipelineStep,
    context: StepContext,
  ): Promise<Attempt> {
    const run = context.signal;
    if (run?.aborted) {
      return { error: `Step "${step.name}" was stopped before it started.`, stopped: true };
    }

    const stop = new AbortController();
    const stopped = new Promise<typeof STOPPED>((resolve) => {
      stop.signal.addEventListener('abort', () => resolve(STOPPED), { once: true });
    });
    const onRunAbort = (): void => stop.abort();
    run?.addEventListener('abort', onRunAbort, { once: true });

    let timedOut = false;
    const timeout = step.timeout;
    const timer =
      timeout !== undefined && timeout > 0
        ? setTimeout(() => {
            timedOut = true;
            stop.abort();
          }, timeout)
        : undefined;

    const work = inItsOwnRun(() => {
      stopsThisRun(() => stop.signal.aborted);
      return handler(step, { ...context, signal: stop.signal });
    });
    try {
      const outcome = await Promise.race([work, stopped]);
      if (outcome !== STOPPED) {
        return { result: outcome };
      }
      if (timedOut) {
        return {
          error: `Step "${step.name}" timed out after ${timeout} ms.${muteLeftWords(step)}`,
        };
      }
      return await this.endingOfStopped(step, work);
    } catch (err) {
      if (err instanceof StepCancelledError) {
        return {
          error: err.message,
          stopped: true,
          ...(err.output !== undefined ? { output: err.output } : {}),
        };
      }
      if (err instanceof RetryableStepFailure) {
        return { error: err.message, failure: err.result };
      }
      return { error: extractErrorMessage(err) };
    } finally {
      clearTimeout(timer);
      run?.removeEventListener('abort', onRunAbort);
    }
  }

  /**
   * How a step its run stopped ended, its handler told: the handler's own
   * ending when it comes within {@link STOP_SETTLE_MS} — a result, or a
   * cancel with what the step had done —, the step stopped otherwise. A
   * failure that came of the stop is the step stopped, with what it said.
   */
  private async endingOfStopped(
    step: PipelineStep,
    work: Promise<PipelineStepResult>,
  ): Promise<Attempt> {
    const unsaid = `Step "${step.name}" was stopped before it finished.`;
    const ending = await settledWithin(work, STOP_SETTLE_MS);
    if (ending === undefined) return { error: `${unsaid}${muteLeftWords(step)}`, stopped: true };
    if ('value' in ending) {
      const result = ending.value;
      return { result: result.status === 'failed' ? { ...result, status: 'stopped' } : result };
    }
    const { thrown } = ending;
    if (thrown instanceof StepCancelledError) {
      return {
        error: thrown.message,
        stopped: true,
        ...(thrown.output !== undefined ? { output: thrown.output } : {}),
      };
    }
    return { error: unsaid, stopped: true };
  }

  /**
   * Say why a step cannot do its work, before it runs: its type has no
   * handler, its timeout cannot be kept, or its configuration leaves the
   * handler nothing to do.
   * @param step - The step to check
   * @param context - Where the step sits in its pipeline; without it, what
   *   depends on the steps around it is not checked
   * @returns The reason, or undefined when the step can run
   */
  check(step: PipelineStep, context?: StepCheckContext): string | undefined {
    if (!this.handlers.has(step.type)) {
      return notRunnable(step);
    }
    return timeoutProblem(step) ?? this.checks.get(step.type)?.(step, context);
  }

  /**
   * Retrieve the handler registered for a specific step type.
   * A type with no handler gets one that refuses the step, so that a caller
   * holding a handler can never turn an unknown type into a success.
   * @param type - The step type to look up
   * @returns The handler function for the step type
   */
  getExecutor(type: PipelineStepType): StepHandler {
    return this.handlers.get(type) ?? this.refusingHandler;
  }

  /**
   * Register a custom handler for a specific step type.
   * Replaces any previously registered handler for that type, and the
   * configuration check that came with it: a replacement reads its own config,
   * and brings the check that reads it, if any.
   * @param type - The step type to register
   * @param handler - The handler function
   * @param check - Says, before the run, what in a step's configuration keeps
   *   the handler from doing its work
   */
  registerHandler(type: PipelineStepType, handler: StepHandler, check?: StepCheck): void {
    this.handlers.set(type, handler);
    if (check) {
      this.checks.set(type, check);
    } else {
      this.checks.delete(type);
    }
  }

  /**
   * Wrap the handler registered for a step type, its configuration check
   * kept: what runs around the step's work, such as holding a run's time
   * budget while a Delay waits. A type with no handler is left as it is.
   * @param type - The step type whose handler to wrap
   * @param wrap - Given the handler, the one to run in its place
   */
  wrapHandler(type: PipelineStepType, wrap: (handler: StepHandler) => StepHandler): void {
    const handler = this.handlers.get(type);
    if (handler) this.handlers.set(type, wrap(handler));
  }

  private readonly refusingHandler: StepHandler = async (
    step: PipelineStep,
  ): Promise<PipelineStepResult> =>
    createFailureResult(step, notRunnable(step), new Date().toISOString());

  /**
   * Delay and Condition run wherever a pipeline runs. Backup, Compare,
   * Pre-check, Notification, Approval, Sync, Seed, Anonymize, Checkpoint and
   * Rewind run through the modules that own their work, which the extension
   * registers for its runs (see `pipelineSteps.ts`). The others — Restore and
   * Delete, which write to an org with no run of their own to bound them —
   * have no handler, and are refused.
   */
  private registerDefaults(): void {
    this.handlers.set('delay', this.createDelayHandler());
    this.checks.set('delay', checkDelay);
    this.handlers.set('condition', this.createConditionHandler());
    this.checks.set('condition', checkCondition);
  }

  private createDelayHandler(): StepHandler {
    return async (step: PipelineStep, context: StepContext): Promise<PipelineStepResult> => {
      const startTime = new Date().toISOString();
      const durationMs = delayMs(step.config);
      if (durationMs === undefined) {
        return createFailureResult(step, checkDelay(step) ?? 'No usable duration', startTime);
      }

      const began = Date.now();
      const waited = await wait(durationMs, context.signal);
      if (!waited) {
        return createFailureResult(
          step,
          `Delay step "${step.name}" was stopped before its ${durationMs} ms wait ended.`,
          startTime,
        );
      }

      const heldMs = Math.max(durationMs, Date.now() - began);
      return createSuccessResult(
        step,
        { delayed: durationMs, heldMs },
        startTime,
        waitedWords(durationMs, heldMs),
      );
    };
  }

  private createConditionHandler(): StepHandler {
    return async (step: PipelineStep, context: StepContext): Promise<PipelineStepResult> => {
      const startTime = new Date().toISOString();
      const refusal = conditionProblem(step);

      if (refusal || !step.condition) {
        return createFailureResult(step, refusal ?? 'No condition', startTime);
      }

      // Held or not, the answer is the step's work, and the run reads it: a
      // condition that does not hold keeps the steps after it from running.
      // The one evaluation the router makes serves here too, so a Condition
      // step and a condition on any other step cannot answer differently.
      try {
        const conditionMet = evaluateCondition(step.condition, context.variables);
        return createSuccessResult(
          step,
          { conditionMet },
          startTime,
          conditionMet ? 'The condition held.' : 'The condition did not hold.',
        );
      } catch (err) {
        return createFailureResult(
          step,
          `Condition step "${step.name}" could not be evaluated: ${extractErrorMessage(err)}.`,
          startTime,
        );
      }
    };
  }
}
