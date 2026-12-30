import { describe, expect, it, vi } from 'vitest';
import type { BaseMessage } from '@sandforge/shared';

import type { HandlerDeps } from './HandlerTypes.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { refusesNeverMasked } from './neverMaskedAnswer.js';

describe('refusesNeverMasked', () => {
  const asked = inboundRequest({
    id: 'msg-1',
    type: 'dataops:anonymize:preview',
    timestamp: 1,
    payload: {},
  } as BaseMessage);

  function refused(objects: string[]) {
    const postToWebview = vi.fn();
    const deps = { log: vi.fn(), broker: { postToWebview }, nextId: () => 'id' };
    const answer = refusesNeverMasked(
      deps as unknown as HandlerDeps,
      'dataops:anonymize:preview',
      asked,
      objects,
    );
    return { answer, posted: postToWebview.mock.calls.map(([message]) => message as unknown) };
  }

  it('answers with the refusal and its code where one of the objects is the users, whatever its case', () => {
    const { answer, posted } = refused(['Contact', 'user']);

    expect(answer).toBe(true);
    expect(posted).toEqual([
      expect.objectContaining({
        type: 'dataops:error',
        correlationId: 'msg-1',
        payload: expect.objectContaining({
          code: 'OBJECT_NEVER_MASKED',
          message: expect.stringContaining('No masking writes User'),
        }),
      }),
    ]);
  });

  it('lets go on a masking of objects it may write', () => {
    expect(refused(['Contact', 'Invoice__c'])).toEqual({ answer: false, posted: [] });
  });
});
