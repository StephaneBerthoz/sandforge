import { beforeEach, describe, expect, it } from 'vitest';
import type { AutopilotGraph, AutopilotNodeProgress, ExecutionPlan } from '@sandforge/shared';
import '../../i18n';
import en from '../../i18n/locales/en.json';
import { useAutopilotStore } from '../../stores/useAutopilotStore';
import {
  applyLeftRunError,
  applyNodeProgress,
  followRunWhileAway,
  runRefusalWords,
  sourceRefusalOf,
} from './autopilotRun';
import type { AutopilotRunError } from './autopilotRun';

/** A run's error, as the extension answers its request. */
function runError(payload: AutopilotRunError['payload'], correlationId = 'run-1') {
  return {
    id: 'ext-1',
    type: 'autopilot:error',
    timestamp: Date.parse('2026-11-01T10:25:00.000Z'),
    correlationId,
    payload,
  };
}

const SOURCE = { org: 'SRC', estimate: 1500, remaining: 40, max: 15000 };

describe('the messages of an Autopilot run', () => {
  beforeEach(() => {
    useAutopilotStore.getState().reset();
    useAutopilotStore.setState({
      step: 'executing',
      executionStatus: 'executing',
      targetOrgId: 'org-2',
      run: { requestId: 'run-1', sentAt: Date.parse('2026-11-01T10:15:00.000Z') },
    });
  });

  it('gives the review back with what the error says beside its words', () => {
    applyLeftRunError(
      runError({
        message: 'The mute was refused.',
        checkpoint: { state: 'deleted', deleted: 'nothingWritten' },
      }),
    );

    expect(useAutopilotStore.getState()).toMatchObject({
      step: 'review',
      executionStatus: 'failed',
      errors: ['The mute was refused.'],
      run: null,
      runEnd: {
        orgId: 'org-2',
        startedAt: '2026-11-01T10:15:00.000Z',
        endedAt: '2026-11-01T10:25:00.000Z',
        checkpoint: { state: 'deleted', deleted: 'nothingWritten' },
      },
    });
  });

  it('words a refusal for the reads of the source in the source’s figures', () => {
    expect(runRefusalWords('API_BUDGET_EXCEEDED', sourceRefusalOf(SOURCE))).toContain(
      'it reads about 1,500 API requests of SRC',
    );
    expect(runRefusalWords('API_BUDGET_EXCEEDED', undefined)).toBe(
      en.autopilot.refusal.apiBudgetExceeded,
    );
    expect(sourceRefusalOf({ ...SOURCE, max: '15000' })).toBeUndefined();
    expect(runRefusalWords('AUTOPILOT_STORAGE_EXCEEDED', undefined)).toBeUndefined();
  });

  it('shows its run held, or let go on, as the extension says it, page drawn or not', () => {
    const stop = followRunWhileAway();
    const said = (type: string, payload: Record<string, unknown>): string => {
      const answer = { success: true, operationId: 'run-1', requestId: 'run-1', ...payload };
      const data = { id: 'ext-1', type, timestamp: 0, correlationId: 'monitor-1', payload: answer };
      window.dispatchEvent(new MessageEvent('message', { data }));
      return useAutopilotStore.getState().executionStatus;
    };

    // Paused, then let go on, from Live Operations.
    expect(said('autopilot:pause:response', { paused: true })).toBe('paused');
    expect(said('autopilot:resume:response', { paused: false })).toBe('executing');
    // The run of another panel.
    expect(said('autopilot:pause:response', { requestId: 'run-2', paused: true })).toBe(
      'executing',
    );
    // Paused here while Production Guard asked its question: nothing was held.
    useAutopilotStore.getState().setExecutionStatus('paused');
    expect(said('autopilot:pause:response', { success: false, paused: false })).toBe('executing');
    // Ended, it is held no more, whatever comes late.
    useAutopilotStore.setState({ run: null, executionStatus: 'completed' });
    expect(said('autopilot:pause:response', { paused: true })).toBe('completed');
    stop();
  });

  it('follows its own run alone, until told to stop', () => {
    const stop = followRunWhileAway();
    const post = (data: unknown): void => {
      window.dispatchEvent(new MessageEvent('message', { data }));
    };

    post(runError({ message: 'Another request’s' }, 'other'));
    expect(useAutopilotStore.getState().step).toBe('executing');

    stop();
    post(runError({ message: 'Too late' }));
    expect(useAutopilotStore.getState().step).toBe('executing');
  });
});

describe('the progress of an Autopilot run', () => {
  /** A node's message, as the extension sends it. */
  function progress(
    objectName: string,
    status: AutopilotNodeProgress['payload']['status'],
    wave: number,
    rest: Partial<AutopilotNodeProgress['payload']> = {},
  ): void {
    applyNodeProgress({
      id: 'ext-1',
      type: 'autopilot:node-progress',
      timestamp: Date.now(),
      correlationId: 'run-1',
      payload: { nodeId: objectName, objectName, status, wave, ...rest },
    });
  }
  const currentWave = (): number => useAutopilotStore.getState().liveStats.currentWave;
  const elapsedOf = (name: string): number | undefined =>
    useAutopilotStore.getState().graph?.nodes.find((n) => n.objectApiName === name)?.elapsedMs;

  beforeEach(() => {
    const store = useAutopilotStore.getState();
    store.reset();
    const waves = [['Account', 'Campaign'], ['Contact']];
    store.setPlan({
      waves: waves.map((objects, order) => ({ order, objects, dependsOn: [] })),
    } as unknown as ExecutionPlan);
    store.setGraph({
      nodes: waves.flat().map((objectApiName) => ({
        objectApiName,
        status: 'pending',
        elapsedMs: 0,
      })),
      edges: [],
    } as unknown as AutopilotGraph);
    store.setRun({ requestId: 'run-1', sentAt: Date.now() });
  });

  it('counts its waves from one, says the one under way, and stands at the last once it ended', () => {
    // Every object is announced before the first is written.
    progress('Account', 'processing', 0);
    progress('Campaign', 'processing', 0);
    progress('Contact', 'processing', 1);
    expect(currentWave()).toBe(1);

    progress('Account', 'completed', 0, { recordCount: 4 });
    expect(currentWave()).toBe(1);
    progress('Campaign', 'failed', 0, { error: 'refused' });
    expect(currentWave()).toBe(2);

    // Each object settled once more as the run ends.
    progress('Contact', 'completed', 1, { recordCount: 3 });
    progress('Account', 'completed', 0, { recordCount: 4 });
    progress('Campaign', 'failed', 0, { error: 'refused' });
    progress('Contact', 'completed', 1, { recordCount: 3 });
    expect(currentWave()).toBe(2);
  });

  /** The run of five waves of an object each, but the first, of two; each object announced. */
  function announceFiveWaves(): void {
    const waves = [['Account', 'Campaign'], ['Contact'], ['EmailMessage'], ['Task'], ['Order']];
    const store = useAutopilotStore.getState();
    store.setPlan({
      waves: waves.map((objects, order) => ({ order, objects, dependsOn: [] })),
    } as unknown as ExecutionPlan);
    store.setGraph({
      nodes: waves.flat().map((objectApiName) => ({ objectApiName, status: 'pending' })),
      edges: [],
    } as unknown as AutopilotGraph);
    waves.forEach((objects, wave) =>
      objects.forEach((objectName) => progress(objectName, 'processing', wave)),
    );
  }

  it.each([
    ['in the order of the plan', ['Campaign', 'Contact', 'EmailMessage', 'Task', 'Order']],
    ['in any other', ['Order', 'Task', 'EmailMessage', 'Contact', 'Campaign']],
  ])('stands at the wave a stop came in, its objects settled %s', (_order, stopped) => {
    announceFiveWaves();
    progress('Account', 'completed', 0, { recordCount: 4 });
    expect(currentWave()).toBe(1);

    // The end of a stopped run settles every object, those it never reached too.
    progress('Account', 'completed', 0, { recordCount: 4 });
    for (const objectName of stopped) progress(objectName, 'stopped', 0, { recordCount: 0 });
    expect(currentWave()).toBe(1);
  });

  it('stays at the wave whose last call was on its way when the stop was asked, once that call has ended it', () => {
    progress('Account', 'completed', 0, { recordCount: 4 });
    expect(currentWave()).toBe(1);

    // Asked during the call of the campaigns, which ends and settles the wave.
    progress('Campaign', 'completed', 0, { recordCount: 1, stopAsked: true });
    expect(currentWave()).toBe(1);

    // The end of the run settles each again, and the contacts it never sent.
    progress('Account', 'completed', 0, { recordCount: 4, stopAsked: true });
    progress('Campaign', 'completed', 0, { recordCount: 1, stopAsked: true });
    progress('Contact', 'stopped', 1, { recordCount: 0, notSent: 3, stopAsked: true });
    expect(currentWave()).toBe(1);
  });

  it('is done with an object the user skipped, and not with one the stop cut short', () => {
    announceFiveWaves();
    progress('Account', 'completed', 0, { recordCount: 4 });
    // Skipped from the panel, which draws it so at once.
    useAutopilotStore.getState().updateNodeStatus('Campaign', 'skipped');
    progress('Account', 'completed', 0, { recordCount: 4 });
    expect(currentWave()).toBe(2);

    progress('Campaign', 'skipped', 0, { recordCount: 0 });
    progress('Contact', 'stopped', 1, { recordCount: 1, notSent: 1 });
    progress('EmailMessage', 'stopped', 2, { recordCount: 0 });
    expect(currentWave()).toBe(2);
  });

  it('stands at the wave of the tasks a stop came in, not at the emails it had written and held some of', () => {
    announceFiveWaves();
    progress('Account', 'completed', 0, { recordCount: 4 });
    progress('Campaign', 'completed', 0, { recordCount: 1 });
    progress('Contact', 'completed', 1, { recordCount: 3 });
    progress('EmailMessage', 'completed', 2, { recordCount: 2 });
    expect(currentWave()).toBe(4);

    // Some of its emails waited for their task: the stop ends it as stopped.
    progress('EmailMessage', 'stopped', 2, { recordCount: 2, notSent: 1 });
    progress('Task', 'stopped', 3, { recordCount: 0, notSent: 5 });
    progress('Order', 'stopped', 4, { recordCount: 0, notSent: 5 });
    expect(currentWave()).toBe(4);
  });

  it('draws the bar of an object cut short by an error as far as it went, and that of one refused whole at its end', () => {
    const barOf = (name: string): number | undefined =>
      useAutopilotStore.getState().graph?.nodes.find((node) => node.objectApiName === name)
        ?.progress;
    progress('Account', 'failed', 0, { recordCount: 3, notSent: 1 });
    expect(barOf('Account')).toBe(75);

    progress('Contact', 'failed', 1, { recordCount: 0, failureCount: 3 });
    expect(barOf('Contact')).toBe(100);
  });

  it('keeps how long each object took, which the end of the run does not say again', () => {
    progress('Account', 'completed', 0, { recordCount: 4, elapsedMs: 5200 });
    progress('Account', 'completed', 0, { recordCount: 4 });

    expect(elapsedOf('Account')).toBe(5200);
    expect(elapsedOf('Contact')).toBe(0);
  });

  it('dates the run from the first object it announces, and once', () => {
    expect(useAutopilotStore.getState().run?.startedAt).toBeUndefined();
    progress('Account', 'processing', 0);
    const startedAt = useAutopilotStore.getState().run?.startedAt;
    expect(startedAt).toBeTypeOf('number');

    useAutopilotStore.getState().setRun({ requestId: 'run-1', sentAt: 1, startedAt: 2 });
    progress('Contact', 'processing', 1);
    expect(useAutopilotStore.getState().run?.startedAt).toBe(2);
  });
});
