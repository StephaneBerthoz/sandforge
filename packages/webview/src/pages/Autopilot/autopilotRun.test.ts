import { beforeEach, describe, expect, it } from 'vitest';
import '../../i18n';
import en from '../../i18n/locales/en.json';
import { useAutopilotStore } from '../../stores/useAutopilotStore';
import {
  applyLeftRunError,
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
