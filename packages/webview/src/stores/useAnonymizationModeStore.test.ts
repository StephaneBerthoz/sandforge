import { describe, it, expect, beforeEach, vi } from 'vitest';

import { askRunMode, defaultRunMode, useAnonymizationModeStore } from './useAnonymizationModeStore';

const mockPostMessage = vi.fn();

vi.mock('../hooks/useVSCodeApi', () => ({
  getVscodeApi: () => ({
    postMessage: mockPostMessage,
    getState: () => undefined,
    setState: () => undefined,
  }),
}));

/** The questions the panel sent, by id. */
function asked(): string[] {
  return mockPostMessage.mock.calls
    .map((c) => (c[0] as { payload: { id: string; type: string } }).payload)
    .filter((m) => m.type === 'anonymization:mode:ask')
    .map((m) => m.id);
}

/** The extension's answer to a question. */
function answer(correlationId: string, mode: string, setting: string): void {
  window.dispatchEvent(
    new MessageEvent('message', {
      data: {
        id: 'x',
        type: 'anonymization:mode:ask:response',
        correlationId,
        timestamp: 0,
        payload: { mode, setting, kept: setting !== 'ask' },
      },
    }),
  );
}

describe('the anonymization mode of the panel', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
    useAnonymizationModeStore.setState({ setting: undefined });
  });

  it('takes the setting an extension message says, and nothing it does not offer', () => {
    useAnonymizationModeStore.getState().adoptSetting('everything');
    expect(useAnonymizationModeStore.getState().setting).toBe('everything');
    useAnonymizationModeStore.getState().adoptSetting('all');
    expect(useAnonymizationModeStore.getState().setting).toBe('everything');
  });

  it('goes standard with no question while the extension has said nothing, and as the setting says otherwise', async () => {
    expect(defaultRunMode(undefined)).toBe('standard');
    expect(await askRunMode()).toBe('standard');
    useAnonymizationModeStore.setState({ setting: 'everything' });
    expect(await askRunMode()).toBe('everything');
    expect(asked()).toEqual([]);
  });

  it('asks the extension once while the setting is ask, two runs waiting on one answer', async () => {
    useAnonymizationModeStore.setState({ setting: 'ask' });

    const first = askRunMode();
    const second = askRunMode();
    expect(asked()).toHaveLength(1);
    answer(asked()[0], 'everything', 'everything');

    expect(await first).toBe('everything');
    expect(await second).toBe('everything');
    expect(useAnonymizationModeStore.getState().setting).toBe('everything');
  });

  it('goes standard and asks again next time when the question is closed unanswered', async () => {
    useAnonymizationModeStore.setState({ setting: 'ask' });

    const run = askRunMode();
    answer(asked()[0], 'standard', 'ask');
    expect(await run).toBe('standard');

    const next = askRunMode();
    expect(asked()).toHaveLength(2);
    // Answered, or the next run asked for would wait on this question.
    answer(asked()[1], 'standard', 'ask');
    expect(await next).toBe('standard');
  });
});
