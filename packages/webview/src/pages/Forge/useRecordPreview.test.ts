import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BaseMessage } from '@sandforge/shared';

const mockPostMessage = vi.fn();
const stableApi = {
  postMessage: (...args: unknown[]) => mockPostMessage(...args),
  getState: () => undefined,
  setState: () => undefined,
};
vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => stableApi,
  getVscodeApi: () => stableApi,
}));

import '../../i18n';
import { CERTIFICATE_REFUSED, CERTIFICATE_REFUSED_SAID } from '../../test/orgNotReached';
import { useRecordPreview } from './useRecordPreview';

const GONE = '500AB00000AAAAAAAA';
const THERE = '500AB00000BBBBBBBB';

/** The previews asked for, in order. */
function asked(): Array<BaseMessage & { payload: { recordId: string; orgId: string } }> {
  return mockPostMessage.mock.calls
    .map(
      ([envelope]) =>
        (envelope as { payload: BaseMessage & { payload: { recordId: string; orgId: string } } })
          .payload,
    )
    .filter((message) => message.type === 'forge:preview');
}

/** The extension answering the preview `request` with an error. */
function refused(request: BaseMessage, payload: Record<string, unknown>): void {
  const data = {
    id: 'ext-1',
    type: 'forge:preview:error',
    timestamp: 0,
    correlationId: request.id,
    payload,
  };
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data }));
  });
}

/** The extension answering the preview `request` that the record is not there. */
const notThere = (request: BaseMessage): void =>
  refused(request, { code: 'RECORD_NOT_FOUND', orgName: 'DEV', message: '', retryable: false });

describe('useRecordPreview', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockPostMessage.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** The hook on `recordId`, its preview asked for. */
  function previewing(recordId: string) {
    const hook = renderHook(({ id, org }) => useRecordPreview(id, org), {
      initialProps: { id: recordId, org: 'org-src' },
    });
    act(() => void vi.runAllTimers());
    return hook;
  }

  it('says no longer of another record that it is not in the source', () => {
    const { result, rerender } = previewing(GONE);
    notThere(asked()[0]!);
    expect(result.current.previewNotInSource).toBe(true);

    rerender({ id: THERE, org: 'org-src' });

    expect(result.current.previewNotInSource).toBe(false);
    expect(result.current.previewError).toBeNull();
  });

  it('asks for a record given while the one before was on its way, and takes no answer of that one', () => {
    // It waited on the first answer and dropped it: the second record was
    // never previewed, the button to ask again off for good.
    const { result, rerender } = previewing(GONE);
    rerender({ id: THERE, org: 'org-src' });
    act(() => void vi.runAllTimers());
    notThere(asked()[0]!);

    expect(asked().map(({ payload }) => payload.recordId)).toEqual([GONE, THERE]);
    expect(result.current.previewNotInSource).toBe(false);
    expect(result.current.previewLoading).toBe(true);
  });

  it('says in the words of the page that a certificate kept the record from being read', () => {
    const { result } = previewing(THERE);
    refused(asked()[0]!, CERTIFICATE_REFUSED);

    expect(result.current.previewError).toBe(CERTIFICATE_REFUSED_SAID);
    expect(result.current.previewNotInSource).toBe(false);
  });

  it('asks the source picked while the one before was answering', () => {
    const { rerender } = previewing(GONE);
    rerender({ id: GONE, org: 'org-src2' });
    act(() => void vi.runAllTimers());

    expect(asked().map(({ payload }) => payload.orgId)).toEqual(['org-src', 'org-src2']);
  });
});
