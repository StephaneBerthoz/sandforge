import { describe, expect, it, vi } from 'vitest';
import {
  FORGE_SENT_TWICE_MESSAGE,
  SENT_TWICE,
  SENT_TWICE_MESSAGE,
  SentTwiceError,
} from './sentTwice.js';
import { sendHandlerError } from './HandlerTypes.js';
import { inboundRequest } from '../../test/mockFactories.js';

describe('what a request sent twice is refused with', () => {
  it('is a sentence with no id in it, which says that nothing was written', () => {
    for (const text of [SENT_TWICE_MESSAGE, FORGE_SENT_TWICE_MESSAGE]) {
      expect(text).toMatch(/twice/);
      expect(text).toMatch(/wrote nothing/);
      expect(text).not.toMatch(/Duplicate operation|[0-9a-f]{8}-/);
    }
  });

  it('goes to the page under its code, by which the page says it in its language', () => {
    const postToWebview = vi.fn();
    sendHandlerError(
      { log: vi.fn(), broker: { postToWebview } as never, nextId: () => 'answer-1' },
      'sync:execute',
      'sync:error',
      inboundRequest({ id: 'asked-1', type: 'sync:execute', timestamp: 0 }),
      new SentTwiceError(),
    );

    expect(postToWebview.mock.calls.map(([message]) => message)).toEqual([
      expect.objectContaining({
        type: 'sync:error',
        correlationId: 'asked-1',
        payload: { message: SENT_TWICE_MESSAGE, code: SENT_TWICE, retryable: false },
      }),
    ]);
  });
});
