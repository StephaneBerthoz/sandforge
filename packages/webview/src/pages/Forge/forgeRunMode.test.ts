import { describe, it, expect, beforeEach, vi } from 'vitest';

import { useAnonymizationModeStore } from '../../stores/useAnonymizationModeStore';
import type { ForgeTemplate } from '@sandforge/shared';
import { forgeRunAnonymization, startInRunMode, templateModeOf } from './forgeRunMode';

const mockPostMessage = vi.fn();

vi.mock('../../hooks/useVSCodeApi', () => ({
  getVscodeApi: () => ({
    postMessage: mockPostMessage,
    getState: () => undefined,
    setState: () => undefined,
  }),
}));

describe('forgeRunAnonymization', () => {
  it('leaves a standard run as the switch says, and says nothing of a mode', () => {
    expect(forgeRunAnonymization(false, 'standard')).toEqual({ anonymizePII: false });
    expect(forgeRunAnonymization(true, 'standard')).toEqual({ anonymizePII: true });
  });

  it('says everything whatever the switch, and turns it on for an answer just given', () => {
    expect(forgeRunAnonymization(false, 'everything')).toEqual({
      anonymizePII: false,
      anonymizationMode: 'everything',
    });
    expect(forgeRunAnonymization(false, 'everything', true)).toEqual({
      anonymizePII: true,
      anonymizationMode: 'everything',
    });
  });
});

describe('templateModeOf', () => {
  const config = {
    inputMode: 'record' as const,
    depth: 'direct' as const,
    anonymizePII: true,
    skipEmpty: false,
    batchSize: 'auto' as const,
  };

  it('is everything of a template saved from a run that anonymized everything and says what it left, and of no other', () => {
    const everything = { ...config, anonymizationMode: 'everything' as const };
    const listing = (asRead?: string[]): Pick<ForgeTemplate, 'anonymization'> => ({
      anonymization: {
        rules: {},
        fields: [{ objectApiName: 'Contact', fieldNames: ['Email'], ...(asRead && { asRead }) }],
      },
    });

    expect(templateModeOf({ config: everything, ...listing([]) })).toBe('everything');
    // Saved before 1.96.0, its run may have been held to the list of another.
    expect(templateModeOf({ config: everything, ...listing() })).toBe('standard');
    expect(templateModeOf({ config, ...listing(['Phone']) })).toBe('standard');
    expect(templateModeOf({ config: { ...everything, anonymizePII: false }, ...listing([]) })).toBe(
      'standard',
    );
  });
});

describe('startInRunMode', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
    useAnonymizationModeStore.setState({ setting: undefined });
  });

  it('starts at once with no question when the setting says the mode', () => {
    const start = vi.fn();
    useAnonymizationModeStore.setState({ setting: 'everything' });

    expect(startInRunMode(true, start)).toBe(true);
    expect(start).toHaveBeenCalledWith({ anonymizePII: true, anonymizationMode: 'everything' });
    expect(mockPostMessage).not.toHaveBeenCalled();
  });

  it('asks first while the setting is ask, and starts in the answer', async () => {
    const start = vi.fn();
    useAnonymizationModeStore.setState({ setting: 'ask' });

    expect(startInRunMode(false, start)).toBe(false);
    expect(start).not.toHaveBeenCalled();
    const question = (mockPostMessage.mock.calls[0][0] as { payload: { id: string; type: string } })
      .payload;
    expect(question.type).toBe('anonymization:mode:ask');
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          id: 'a',
          type: 'anonymization:mode:ask:response',
          correlationId: question.id,
          timestamp: 0,
          payload: { mode: 'everything', setting: 'everything', kept: true },
        },
      }),
    );
    await vi.waitFor(() => expect(start).toHaveBeenCalled());
    expect(start).toHaveBeenCalledWith({ anonymizePII: true, anonymizationMode: 'everything' });
  });
});
