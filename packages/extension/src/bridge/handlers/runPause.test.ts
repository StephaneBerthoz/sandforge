import { describe, expect, it, vi } from 'vitest';
import { inboundRequest } from '../../test/mockFactories';
import { NO_RUN_TO_PAUSE, answerRunPause, runPausePayloadSchema } from './runPause';

/** What the panels are answered. */
function answered(
  ...[asked, held]: [Parameters<typeof answerRunPause>[3], Parameters<typeof answerRunPause>[4]]
) {
  const postToWebview = vi.fn();
  const deps = { broker: { postToWebview }, nextId: () => 'n-1', log: vi.fn() };
  answerRunPause(
    deps as unknown as Parameters<typeof answerRunPause>[0],
    inboundRequest({ id: 'ask-1', type: 'forge:pause', timestamp: 0 }),
    'forge:pause:response',
    asked,
    held,
  );
  return postToWebview.mock.calls.map(([message]) => message as Record<string, unknown>);
}

describe('answerRunPause', () => {
  it('tells every panel the run is held, by the id of its row and by its request', () => {
    expect(
      answered(undefined, { operationId: 'forge-execute-1', requestId: 'wv-run', paused: true }),
    ).toEqual([
      expect.objectContaining({
        type: 'forge:pause:response',
        correlationId: 'ask-1',
        payload: {
          success: true,
          operationId: 'forge-execute-1',
          requestId: 'wv-run',
          paused: true,
        },
      }),
    ]);
  });

  it('says of a run not found under way that it is not held, naming it as it was asked', () => {
    expect(answered({ requestId: 'wv-run' }, undefined)[0]?.payload).toEqual({
      success: false,
      operationId: '',
      requestId: 'wv-run',
      paused: false,
      error: NO_RUN_TO_PAUSE,
    });
    expect(answered({ operationId: 'forge-execute-1' }, undefined)[0]?.payload).toEqual({
      success: false,
      operationId: 'forge-execute-1',
      paused: false,
      error: NO_RUN_TO_PAUSE,
    });
  });
});

describe('runPausePayloadSchema', () => {
  it('takes a run named by either id, or by none', () => {
    expect(runPausePayloadSchema.safeParse(undefined).success).toBe(true);
    expect(runPausePayloadSchema.safeParse({}).success).toBe(true);
    expect(runPausePayloadSchema.safeParse({ operationId: 'a', requestId: 'b' }).success).toBe(
      true,
    );
    expect(runPausePayloadSchema.safeParse({ operationId: '' }).success).toBe(false);
  });
});
