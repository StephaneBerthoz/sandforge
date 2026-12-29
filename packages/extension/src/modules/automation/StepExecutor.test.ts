import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  RetryableStepFailure,
  STOP_SETTLE_MS,
  StepCancelledError,
  StepExecutor,
  waitedWords,
} from './StepExecutor';
import type { StepContext } from './StepExecutor';
import { stoppedFromNow } from '../../core/engine/runStop.js';
import type { PipelineStep, PipelineStepResult, PipelineStepType } from '@sandforge/shared';

function createStep(overrides?: Partial<PipelineStep>): PipelineStep {
  return {
    id: 'step-1',
    name: 'Test Step',
    type: 'seed',
    config: {},
    continueOnError: false,
    ...overrides,
  };
}

function createContext(overrides?: Partial<StepContext>): StepContext {
  return {
    variables: {},
    previousResults: [],
    pipelineId: 'pipeline-1',
    runId: 'run-1',
    ...overrides,
  };
}

/**
 * The ten step types the executor has no handler of its own for, which run
 * once the extension registers the module flows they use (see
 * `pipelineSteps.ts`). Each of them used to go to a pass-through that
 * answered "completed" without doing anything; with no flow registered, each
 * is refused, never run.
 */
const UNRUNNABLE_TYPES: PipelineStepType[] = [
  'seed',
  'sync',
  'backup',
  'anonymize',
  'checkpoint',
  'rewind',
  'compare',
  'precheck',
  'notification',
  'approval',
];

/**
 * The step types no pipeline runs, whatever is registered: Restore and
 * Delete write to an org and run from their own pages.
 */
const PAGE_ONLY_TYPES: PipelineStepType[] = ['restore', 'delete'];

describe('StepExecutor', () => {
  let executor: StepExecutor;

  beforeEach(() => {
    vi.useFakeTimers();
    executor = new StepExecutor();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('execute', () => {
    it.each(PAGE_ONLY_TYPES)(
      'refuses a %s step for good and says where it runs, not that a release to come will run it',
      async (type) => {
        const step = createStep({ type, name: 'Put back' });
        const reason =
          `Step "Put back" is a ${type} step: Restore and Delete write to an org and run only ` +
          'from their own pages (DataOps); remove it from the pipeline.';

        expect(executor.check(step)).toBe(reason);
        const result = await executor.execute(step, createContext());

        expect(result.status).toBe('failed');
        expect(result.error).toBe(reason);
        expect(result.error).not.toMatch(/\byet\b/);
      },
    );

    it.each(UNRUNNABLE_TYPES)('refuses a %s step instead of reporting it done', async (type) => {
      const step = createStep({ type, name: 'Load Accounts' });

      const result = await executor.execute(step, createContext());

      expect(result.status).toBe('failed');
      expect(result.error).toBe(
        `Step "Load Accounts" is a ${type} step, and this step type cannot run in a pipeline yet.`,
      );
      expect(result.output).toBeUndefined();
      expect(result.stepId).toBe('step-1');
      expect(result.stepType).toBe(type);
    });

    it('refuses a step type outside the union, as the AI draft and the predefined templates name them', async () => {
      for (const type of ['dataops', 'dataops:backup', 'monitor:refresh']) {
        const result = await executor.execute(
          createStep({ type: type as PipelineStepType }),
          createContext(),
        );
        expect(result.status).toBe('failed');
        // Not "yet": no release has the type, and the reader is told what to do.
        expect(result.error).toBe(
          `Step "Test Step" is a "${type}" step, a step type this release of SandForge does not ` +
            'have: the pipeline was saved by a later release, or written by hand. Remove the ' +
            'step, or update SandForge.',
        );
      }
    });

    it('refuses a step it cannot run at once, however many retries it is given', async () => {
      const result = await executor.execute(
        createStep({ type: 'backup', retries: 3, timeout: 1_000 }),
        createContext(),
      );

      expect(result.status).toBe('failed');
      expect(vi.getTimerCount()).toBe(0);
    });

    it('should handle the delay step by waiting the configured duration', async () => {
      const step = createStep({ type: 'delay', config: { durationMs: 500 } });
      const context = createContext();

      const promise = executor.execute(step, context);
      vi.advanceTimersByTime(500);
      const result = await promise;

      expect(result.status).toBe('completed');
      expect(result.output).toEqual({ delayed: 500, heldMs: 500 });
    });

    it('waits the seconds the Step Config Panel writes, not 0 ms', async () => {
      // The panel stores `seconds`; the handler used to read only `durationMs`,
      // so every delay set in the UI waited nothing and reported the wait done.
      let settled = false;
      const promise = executor
        .execute(createStep({ type: 'delay', config: { seconds: 2 } }), createContext())
        .then((result) => {
          settled = true;
          return result;
        });

      await vi.advanceTimersByTimeAsync(1_999);
      expect(settled).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      const result = await promise;
      expect(result.status).toBe('completed');
      expect(result.output).toEqual({ delayed: 2_000, heldMs: 2_000 });
    });

    it('waits 0 seconds when that is what the step asks for', async () => {
      const promise = executor.execute(
        createStep({ type: 'delay', config: { seconds: 0 } }),
        createContext(),
      );
      await vi.advanceTimersByTimeAsync(0);

      expect((await promise).output).toEqual({ delayed: 0, heldMs: 0 });
    });

    it('refuses a Delay step with no duration instead of calling a 0 ms wait done', async () => {
      const result = await executor.execute(
        createStep({ type: 'delay', name: 'Pause', config: {} }),
        createContext(),
      );

      expect(result.status).toBe('failed');
      expect(result.error).toBe(
        'Delay step "Pause" has no duration: set how many seconds it waits.',
      );
    });

    it.each([
      ['a negative number of seconds', { seconds: -5 }],
      ['seconds that are not a number', { seconds: '10' }],
      ['seconds that are not finite', { seconds: Number.POSITIVE_INFINITY }],
      ['seconds left empty', { seconds: null }],
      ['a wait longer than a timer can hold', { seconds: 25 * 24 * 60 * 60 }],
      ['a negative durationMs', { durationMs: -1 }],
    ])('refuses a Delay step with %s', async (_label, config) => {
      const result = await executor.execute(
        createStep({ type: 'delay', name: 'Pause', config }),
        createContext(),
      );

      expect(result.status).toBe('failed');
      expect(result.error).toContain('Delay step "Pause" has no usable duration');
    });

    it('stops waiting when the run is aborted, and reports the wait unfinished', async () => {
      const aborter = new AbortController();
      let settled = false;
      const promise = executor
        .execute(
          createStep({ type: 'delay', name: 'Pause', config: { seconds: 60 } }),
          createContext({ signal: aborter.signal }),
        )
        .then((result) => {
          settled = true;
          return result;
        });

      await vi.advanceTimersByTimeAsync(1_000);
      aborter.abort();
      await vi.advanceTimersByTimeAsync(0);

      // Settled with 59 s of the wait still on the clock.
      expect(settled).toBe(true);
      const result = await promise;
      expect(result.status).toBe('stopped');
      expect(result.error).toBe('Delay step "Pause" was stopped before its 60000 ms wait ended.');
      expect(vi.getTimerCount()).toBe(0);
    });

    it('does not start waiting when the run was aborted before the step', async () => {
      const aborter = new AbortController();
      aborter.abort();

      const result = await executor.execute(
        createStep({ type: 'delay', name: 'Pause', config: { seconds: 60 } }),
        createContext({ signal: aborter.signal }),
      );

      expect(result.status).toBe('stopped');
      expect(result.error).toBe('Step "Pause" was stopped before it started.');
      expect(vi.getTimerCount()).toBe(0);
    });

    it('stops a step its own timeout gives up on, instead of leaving it running', async () => {
      // The timeout used to reject a race and nothing more: the result said
      // "timed out" while the Delay's 60 s timer went on to its end.
      let settled = false;
      const promise = executor
        .execute(
          createStep({ type: 'delay', name: 'Pause', config: { seconds: 60 }, timeout: 1_000 }),
          createContext(),
        )
        .then((result) => {
          settled = true;
          return result;
        });

      await vi.advanceTimersByTimeAsync(1_000);

      expect(settled).toBe(true);
      const result = await promise;
      expect(result.status).toBe('failed');
      expect(result.error).toBe('Step "Pause" timed out after 1000 ms.');
      expect(result.duration).toBe(1_000);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('stops each timed-out try before the next one starts', async () => {
      // A retry after a timeout started a second try beside the first, still
      // running: three tries of a step that never answers ran at once.
      let running = 0;
      let mostAtOnce = 0;
      executor.registerHandler('seed', (_step, context) => {
        running += 1;
        mostAtOnce = Math.max(mostAtOnce, running);
        context.signal?.addEventListener('abort', () => {
          running -= 1;
        });
        return new Promise<never>(() => {});
      });

      const promise = executor.execute(
        createStep({ type: 'seed', name: 'Load', retries: 2, timeout: 100 }),
        createContext(),
      );
      await vi.advanceTimersByTimeAsync(300);
      const result = await promise;

      expect(result.error).toBe('Step "Load" timed out after 100 ms.');
      expect(mostAtOnce).toBe(1);
      expect(running).toBe(0);
    });

    it('has the calls of a timed-out try told of its stop, and none of the next try', async () => {
      const calls: Array<() => boolean> = [];
      executor.registerHandler('seed', () => {
        calls.push(stoppedFromNow());
        return new Promise<never>(() => {});
      });

      void executor.execute(
        createStep({ type: 'seed', retries: 1, timeout: 100 }),
        createContext(),
      );
      await vi.advanceTimersByTimeAsync(150);

      expect(calls.map((stopped) => stopped())).toEqual([true, false]);
      await vi.advanceTimersByTimeAsync(50);
    });

    it('leaves no timer behind when a step ends within its timeout', async () => {
      const promise = executor.execute(
        createStep({ type: 'delay', config: { seconds: 1 }, timeout: 5_000 }),
        createContext(),
      );
      await vi.advanceTimersByTimeAsync(1_000);

      expect((await promise).status).toBe('completed');
      expect(vi.getTimerCount()).toBe(0);
    });

    it('settles when the run is stopped, even under a handler that ignores its signal, once the wait for it is over', async () => {
      // Otherwise a run stopped by its time budget would wait on that step for
      // ever, and nobody would hear of the run again.
      executor.registerHandler('seed', () => new Promise<never>(() => {}));
      const aborter = new AbortController();
      let settled = false;
      const promise = executor
        .execute(createStep({ type: 'seed', name: 'Load', retries: 3 }), {
          ...createContext(),
          signal: aborter.signal,
        })
        .then((result) => {
          settled = true;
          return result;
        });

      aborter.abort();
      await vi.advanceTimersByTimeAsync(STOP_SETTLE_MS - 1);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);

      expect(settled).toBe(true);
      expect((await promise).error).toBe('Step "Load" was stopped before it finished.');
    });

    it.each(['stopped', 'timed out'] as const)(
      'names, for a step %s that was to mute its org, the command that gives the automation back',
      async (how) => {
        executor.registerHandler('anonymize', () => new Promise<never>(() => {}));
        const aborter = new AbortController();
        const promise = executor.execute(
          createStep({
            type: 'anonymize',
            name: 'Mask',
            config: { muteAutomation: true },
            ...(how === 'timed out' ? { timeout: 100 } : {}),
          }),
          { ...createContext(), signal: aborter.signal },
        );

        if (how === 'stopped') aborter.abort();
        await vi.advanceTimersByTimeAsync(STOP_SETTLE_MS);

        expect((await promise).error).toBe(
          `Step "Mask" ${how === 'stopped' ? 'was stopped before it finished' : 'timed out after 100 ms'}. ` +
            'It was set to mute the automation of its org, which may still be muted: once the step ' +
            'has ended, sandforge audit --left --release-mute --org <alias> gives it back, as the ' +
            'next run that mutes that org does.',
        );
      },
    );

    it('waits for a step its run stopped to say what it left, as its handler says it, where the stop ended it with its call unanswered', async () => {
      let release: () => void = () => undefined;
      executor.registerHandler('seed', async (_step, context) => {
        // The batch under way comes back after the stop, and the run says
        // what it created.
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        expect(context.signal?.aborted).toBe(true);
        throw new StepCancelledError('Seed step "Load" was cancelled: it had created 2 records.', {
          runId: 'run-7',
          totalRecordsCreated: 2,
        });
      });
      const aborter = new AbortController();
      const promise = executor.execute(createStep({ type: 'seed', name: 'Load' }), {
        ...createContext(),
        signal: aborter.signal,
      });

      aborter.abort();
      await vi.advanceTimersByTimeAsync(1_000);
      release();
      const result = await promise;

      expect(result).toMatchObject({
        status: 'stopped',
        error: 'Seed step "Load" was cancelled: it had created 2 records.',
        output: { runId: 'run-7', totalRecordsCreated: 2 },
      });
      expect(vi.getTimerCount()).toBe(0);
    });

    it('should handle the condition step with a matching condition', async () => {
      const step = createStep({
        type: 'condition',
        condition: { field: 'env', operator: 'eq', value: 'production' },
      });
      const context = createContext({ variables: { env: 'production' } });

      const result = await executor.execute(step, context);

      expect(result.status).toBe('completed');
      expect(result.output).toEqual({ conditionMet: true });
    });

    it('should handle the condition step with a non-matching condition', async () => {
      const step = createStep({
        type: 'condition',
        condition: { field: 'env', operator: 'eq', value: 'production' },
      });
      const context = createContext({ variables: { env: 'sandbox' } });

      const result = await executor.execute(step, context);

      expect(result.status).toBe('completed');
      expect(result.output).toEqual({ conditionMet: false });
    });

    it('refuses a Condition step with no condition instead of reporting it met', async () => {
      // What the palette adds: nothing on the page sets a step's condition.
      const result = await executor.execute(
        createStep({ type: 'condition', name: 'Gate' }),
        createContext(),
      );

      expect(result.status).toBe('failed');
      expect(result.error).toBe('Condition step "Gate" has no condition to evaluate.');
      expect(result.output).toBeUndefined();
    });

    it('refuses a condition whose field is blank', async () => {
      const result = await executor.execute(
        createStep({
          type: 'condition',
          name: 'Gate',
          condition: { field: '  ', operator: 'is_empty', value: '' },
        }),
        createContext(),
      );

      expect(result.error).toBe('Condition step "Gate" has no condition to evaluate.');
    });

    it('refuses an operator no condition knows instead of answering false', async () => {
      // The Marketplace's threshold step is written with '>', which evaluated
      // to false and read as a real answer.
      const result = await executor.execute(
        createStep({
          type: 'condition',
          name: 'Gate',
          condition: {
            field: 'apiUsagePercent',
            operator: '>' as never,
            value: '80',
          },
        }),
        createContext({ variables: { apiUsagePercent: '95' } }),
      );

      expect(result.status).toBe('failed');
      expect(result.error).toBe('Condition step "Gate" uses an unknown operator: >.');
    });

    it('fails a Condition step it cannot answer, and says why, instead of answering no', async () => {
      // `Number(undefined ?? '')` is 0, so "count > 5" on a count nobody set
      // came back false, a real-looking answer to a question never asked.
      const gate = createStep({
        type: 'condition',
        name: 'Gate',
        condition: { field: 'count', operator: 'gt', value: 5 },
      });

      const unset = await executor.execute(gate, createContext());
      expect(unset.status).toBe('failed');
      expect(unset.error).toBe(
        'Condition step "Gate" could not be evaluated: "count" has no value to compare with 5.',
      );

      const answered = await executor.execute(gate, createContext({ variables: { count: '7' } }));
      expect(answered.output).toEqual({ conditionMet: true });
    });

    it('refuses a Condition step whose value no number comparison can use', () => {
      expect(
        executor.check(
          createStep({
            type: 'condition',
            name: 'Gate',
            condition: { field: 'count', operator: 'gt', value: 'many' },
          }),
        ),
      ).toBe('Condition step "Gate" compares "count" with "many", which is not a number.');
      expect(
        executor.check(
          createStep({
            type: 'condition',
            name: 'Gate',
            condition: { field: 'id', operator: 'matches', value: '[' },
          }),
        ),
      ).toBe('Condition step "Gate" matches "id" against "[", which is not a valid pattern.');
    });

    it('refuses a Condition step testing the differences of a comparison no Compare step before it makes', () => {
      const gate = createStep({
        id: 'gate',
        type: 'condition',
        name: 'Gate',
        condition: { field: 'compareDifferenceCount', operator: 'gt', value: 10 },
      });
      const compare = createStep({ id: 'compare', type: 'compare', name: 'Diff' });
      const declared = new Set<string>();

      expect(executor.check(gate, { steps: [gate], index: 0, declared })).toBe(
        'Condition step "Gate" tests how many differences a comparison found, and no Compare step comes before it.',
      );
      expect(executor.check(gate, { steps: [compare, gate], index: 1, declared })).toBeUndefined();
    });

    it('refuses a first step that tests how the previous step went', () => {
      const gate = createStep({
        type: 'condition',
        name: 'Gate',
        condition: { field: 'previousStepStatus', operator: 'eq', value: 'failed' },
      });

      expect(executor.check(gate, { steps: [gate], index: 0, declared: new Set() })).toBe(
        'Condition step "Gate" tests how the previous step went, and no step comes before it.',
      );
    });

    it('answers how the previous step went from the value the run hands on', async () => {
      const gate = createStep({
        type: 'condition',
        name: 'Gate',
        condition: { field: 'previousStepStatus', operator: 'eq', value: 'failed' },
      });

      const result = await executor.execute(
        gate,
        createContext({ variables: { previousStepStatus: 'failed' } }),
      );

      expect(result.status).toBe('completed');
      expect(result.output).toEqual({ conditionMet: true });
    });

    it('refuses a step of a type SandForge no longer has, and says to remove it', async () => {
      for (const type of ['script', 'loop', 'parallel']) {
        const step = createStep({ type: type as PipelineStepType, name: 'Old step' });

        const result = await executor.execute(step, createContext());

        expect(result.status).toBe('failed');
        expect(result.error).toBe(
          `Step "Old step" is a ${type} step, which SandForge no longer supports: remove it from the pipeline.`,
        );
      }
    });

    it('should return failure result when handler throws', async () => {
      executor.registerHandler('seed', async () => {
        throw new Error('Seed failed');
      });

      const step = createStep({ type: 'seed' });
      const context = createContext();

      const result = await executor.execute(step, context);

      expect(result.status).toBe('failed');
      expect(result.error).toBe('Seed failed');
    });

    it('should retry on failure up to the configured retries count', async () => {
      let attempts = 0;
      executor.registerHandler('seed', async (s) => {
        attempts++;
        if (attempts < 3) {
          throw new Error('Transient error');
        }
        return {
          stepId: s.id,
          stepName: s.name,
          stepType: s.type,
          status: 'completed',
          startTime: new Date().toISOString(),
        };
      });

      const step = createStep({ type: 'seed', retries: 3 });
      const context = createContext();

      const result = await executor.execute(step, context);

      expect(result.status).toBe('completed');
      expect(attempts).toBe(3);
    });

    it('does not try again a step whose work was cancelled, and says it was stopped', async () => {
      // A Backup cancelled from Live Operations failed like any other error,
      // and each retry took a new snapshot of what the person had stopped.
      const handler = vi.fn(async () => {
        throw new StepCancelledError('Backup was cancelled before it finished.');
      });
      executor.registerHandler('backup', handler);

      const result = await executor.execute(
        createStep({ type: 'backup', name: 'Snap', retries: 3 }),
        createContext(),
      );

      expect(handler).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({
        status: 'stopped',
        error: 'Backup was cancelled before it finished.',
      });
    });

    it("tries again a failure the next try may not meet, and keeps the last try's result, with what it read, once the retries are spent", async () => {
      const failedWith = (s: PipelineStep, read: number): PipelineStepResult => ({
        stepId: s.id,
        stepName: s.name,
        stepType: s.type,
        status: 'failed',
        error: `could not be read (${read})`,
        output: { read },
        startTime: new Date().toISOString(),
      });
      let tries = 0;
      executor.registerHandler('precheck', async (s) => {
        tries++;
        throw new RetryableStepFailure(failedWith(s, tries));
      });

      const result = await executor.execute(
        createStep({ type: 'precheck', retries: 2 }),
        createContext(),
      );

      expect(tries).toBe(3);
      expect(result).toMatchObject({
        status: 'failed',
        error: 'could not be read (3)',
        output: { read: 3 },
      });
    });

    it('marks no other failure stopped', async () => {
      executor.registerHandler('backup', async () => {
        throw new Error('socket hang up');
      });

      const result = await executor.execute(createStep({ type: 'backup' }), createContext());

      expect(result.error).toBe('socket hang up');
      expect(result.status).toBe('failed');
    });
  });

  describe('check', () => {
    it('clears a configured Delay and a configured Condition', () => {
      expect(executor.check(createStep({ type: 'delay', config: { seconds: 5 } }))).toBeUndefined();
      expect(
        executor.check(
          createStep({
            type: 'condition',
            condition: { field: 'env', operator: 'eq', value: 'uat' },
          }),
        ),
      ).toBeUndefined();
    });

    it('gives the reason for every step type that has no handler', () => {
      for (const type of UNRUNNABLE_TYPES) {
        expect(executor.check(createStep({ type }))).toContain('cannot run in a pipeline yet');
      }
    });

    it('clears a step type once a handler is registered for it', () => {
      executor.registerHandler('seed', vi.fn());
      expect(executor.check(createStep({ type: 'seed' }))).toBeUndefined();
    });

    it('keeps the check of a handler it wraps, and runs the wrapper around it', async () => {
      // Held around a Delay's wait, the run's time budget; registered in its
      // place, the Delay lost the check that refuses one with no duration.
      const around = vi.fn();
      executor.wrapHandler('delay', (delay) => async (step, context) => {
        around('before');
        const result = await delay(step, context);
        around('after');
        return result;
      });

      expect(executor.check(createStep({ type: 'delay', name: 'Pause', config: {} }))).toBe(
        'Delay step "Pause" has no duration: set how many seconds it waits.',
      );
      const pending = executor.getExecutor('delay')(
        createStep({ type: 'delay', config: { seconds: 0 } }),
        { variables: {} } as unknown as StepContext,
      );
      await vi.runAllTimersAsync();
      expect((await pending).status).toBe('completed');
      expect(around.mock.calls).toEqual([['before'], ['after']]);
    });

    it('lets a handler registered in place of a built-in one read its own config', () => {
      executor.registerHandler('delay', vi.fn());
      expect(executor.check(createStep({ type: 'delay', config: {} }))).toBeUndefined();
    });

    it('reads a step with the check its handler was registered with', () => {
      const check = vi.fn((step: PipelineStep) =>
        step.config['orgId'] ? undefined : `Backup step "${step.name}" names no org.`,
      );
      executor.registerHandler('backup', vi.fn(), check);

      expect(executor.check(createStep({ type: 'backup', name: 'Snap' }))).toBe(
        'Backup step "Snap" names no org.',
      );
      expect(
        executor.check(createStep({ type: 'backup', config: { orgId: 'org-a' } })),
      ).toBeUndefined();

      // A replacement registered without one reads its own config.
      executor.registerHandler('backup', vi.fn());
      expect(executor.check(createStep({ type: 'backup' }))).toBeUndefined();
    });

    it('refuses a timeout a timer cannot hold, which fired after 1 ms', () => {
      const delay = { type: 'delay' as const, name: 'Wait', config: { seconds: 5 } };
      // 2^31 ms, just past what a timer holds: Node fired it after 1 ms, so
      // the step "timed out" as it started, and every retry with it.
      expect(executor.check(createStep({ ...delay, timeout: 2 ** 31 }))).toBe(
        'Step "Wait" has a timeout of 2147483648 ms, longer than a step can be given: ' +
          'set at most 24 days (2073600000 ms).',
      );
      expect(executor.check(createStep({ ...delay, timeout: Number.POSITIVE_INFINITY }))).toContain(
        'not a number of milliseconds',
      );
      // Twenty-four days is the most a step is given, as for a Delay's wait.
      expect(executor.check(createStep({ ...delay, timeout: 24 * 24 * 3600 * 1000 }))).toBe(
        undefined,
      );
    });
  });

  describe('a timeout past what a timer holds', () => {
    it('fails the step before its handler runs, instead of timing it out after 1 ms', async () => {
      const handler = vi.fn();
      executor.registerHandler('backup', handler);

      const result = await executor.execute(
        createStep({ type: 'backup', name: 'Snap', timeout: 30 * 24 * 3600 * 1000, retries: 2 }),
        createContext(),
      );

      expect(result.status).toBe('failed');
      expect(result.error).toContain('longer than a step can be given');
      expect(handler).not.toHaveBeenCalled();
    });
  });

  describe('what a step says it did', () => {
    it('says how long a Delay waited and whether a Condition held', async () => {
      const waiting = executor.execute(
        createStep({ type: 'delay', config: { seconds: 2 } }),
        createContext(),
      );
      await vi.advanceTimersByTimeAsync(2000);
      expect((await waiting).summary).toBe('Waited 2 s.');
      expect((await waiting).output).toEqual({ delayed: 2000, heldMs: 2000 });

      const held = await executor.execute(
        createStep({
          type: 'condition',
          condition: { field: 'env', operator: 'eq', value: 'uat' },
        }),
        createContext({ variables: { env: 'uat' } }),
      );
      expect(held.summary).toBe('The condition held.');
    });
  });

  describe('a Delay held past its time', () => {
    /** A Delay of `seconds`, the machine asleep `sleptMs` of its wait: the wall clock moves, the timer does not. */
    async function delayWhileAsleep(seconds: number, sleptMs: number) {
      const waiting = executor.execute(
        createStep({ type: 'delay', config: { seconds } }),
        createContext(),
      );
      await vi.advanceTimersByTimeAsync(1000);
      vi.setSystemTime(Date.now() + sleptMs);
      await vi.advanceTimersByTimeAsync(seconds * 1000 - 1000);
      return waiting;
    }

    it('says how long it held by the wall clock past the margin, and names a clock or a sleep without saying the machine slept', async () => {
      // The Delay of 7 500 s that held 7 830.8 s. A second one held 7 811.3 s
      // on a virtual machine that never slept: its timers ran on a clock 4.6 %
      // slower than the wall's, and "the machine may have slept" gave a cause
      // that was not one.
      const result = await delayWhileAsleep(7500, 330_800);

      expect(result.status).toBe('completed');
      expect(result.summary).toBe(
        'Waited 7830.8 s by the wall clock, 330.8 s more than the 7500 s asked: the ' +
          "machine's clock or a sleep may account for it.",
      );
      expect(result.output).toEqual({ delayed: 7_500_000, heldMs: 7_830_800 });
      expect(waitedWords(7_500_000, 7_811_254)).toBe(
        'Waited 7811.3 s by the wall clock, 311.3 s more than the 7500 s asked: the ' +
          "machine's clock or a sleep may account for it.",
      );
      expect(result.summary).not.toContain('slept');
    });

    it('says the time it held within the margin, and nothing of a sleep', async () => {
      const result = await delayWhileAsleep(7500, 60_000);

      expect(result.summary).toBe('Waited 7560 s.');
    });

    it('keeps a margin of 5 s on a short wait', async () => {
      expect(waitedWords(2000, 6900)).toBe('Waited 6.9 s.');
      expect(waitedWords(2000, 7100)).toMatch(
        /^Waited 7\.1 s by the wall clock, 5\.1 s more than the 2 s asked:/,
      );
      // A clock set back during the wait: the timer held what it was asked.
      expect(waitedWords(2000, 1500)).toBe('Waited 2 s.');
    });
  });

  describe('getExecutor', () => {
    it('should return a registered handler for known types', () => {
      const handler = executor.getExecutor('delay');
      expect(handler).toBeDefined();
      expect(typeof handler).toBe('function');
    });

    it('hands out a handler that refuses a type with none of its own', async () => {
      const handler = executor.getExecutor('unknown_type' as never);

      const result = await handler(createStep({ type: 'sync' }), createContext());

      expect(result.status).toBe('failed');
      expect(result.error).toContain('cannot run in a pipeline yet');
    });
  });

  describe('registerHandler', () => {
    it('should allow registering a custom handler', async () => {
      const customHandler = vi.fn().mockResolvedValue({
        stepId: 'step-1',
        stepName: 'Custom',
        stepType: 'seed',
        status: 'completed',
      });

      executor.registerHandler('seed', customHandler);
      const step = createStep({ type: 'seed' });
      const context = createContext();

      await executor.execute(step, context);

      expect(customHandler).toHaveBeenCalledTimes(1);
      // The run's context, with a signal of the step's own that its timeout
      // and the run can both abort.
      expect(customHandler).toHaveBeenCalledWith(step, {
        ...context,
        signal: expect.any(AbortSignal),
      });
    });
  });
});
