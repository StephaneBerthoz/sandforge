import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { BaseMessage, OrgOwnObject } from '@sandforge/shared';

const mockPostMessage = vi.fn();

/** Stable identity so useSendMessage's useCallback does not re-fire. */
const stableApi = {
  postMessage: (...args: unknown[]) => mockPostMessage(...args),
  getState: () => undefined,
  setState: () => undefined,
};

vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => stableApi,
  getVscodeApi: () => stableApi,
}));

import { useOwnObjects } from './useOwnObjects';

/** Every `seed:own-objects` the hook sent through the bridge. */
function asked(): Array<BaseMessage & { payload: { orgId: string } }> {
  return mockPostMessage.mock.calls
    .map((call) => (call[0] as { payload: BaseMessage & { payload: { orgId: string } } }).payload)
    .filter((message) => message.type === 'seed:own-objects');
}

/** Answer the last request the hook sent, correlated to it as the extension does. */
function answer(type: string, payload: unknown): void {
  const request = asked().pop();
  if (!request) throw new Error("no 'seed:own-objects' was sent");
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          id: `resp-${Math.random()}`,
          type,
          timestamp: Date.now(),
          correlationId: request.id,
          payload,
        },
      }),
    );
  });
}

const OWN: OrgOwnObject[] = [
  { apiName: 'Invoice__c', label: 'Invoice', records: 0 },
  { apiName: 'Payment__c', label: 'Payment', records: 12 },
];

describe('useOwnObjects', () => {
  beforeEach(() => mockPostMessage.mockClear());

  it("asks for the org's own objects and hands them over once answered", () => {
    const { result } = renderHook(() => useOwnObjects('org-dev'));

    expect(asked().map((message) => message.payload)).toEqual([{ orgId: 'org-dev' }]);
    expect(result.current.settled).toBe(false);
    expect(result.current.objects).toBeUndefined();

    answer('seed:own-objects:response', { orgId: 'org-dev', objects: OWN });

    expect(result.current.settled).toBe(true);
    expect(result.current.objects).toEqual(OWN);
  });

  it('asks nothing while no org is named', () => {
    const { result } = renderHook(() => useOwnObjects(''));

    expect(asked()).toEqual([]);
    expect(result.current.objects).toBeUndefined();
  });

  it('settles with no objects when the org would not say', () => {
    const { result } = renderHook(() => useOwnObjects('org-dev'));

    answer('seed:error', { code: 'SEED_ERROR', message: 'Session expired' });

    expect(result.current.settled).toBe(true);
    expect(result.current.objects).toBeUndefined();
  });

  it('takes no answer for another org than the one asked about', () => {
    const { result } = renderHook(() => useOwnObjects('org-dev'));

    answer('seed:own-objects:response', { orgId: 'org-other', objects: OWN });

    expect(result.current.objects).toBeUndefined();
  });
});
