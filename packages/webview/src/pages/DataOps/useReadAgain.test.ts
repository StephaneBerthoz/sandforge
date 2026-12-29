import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useReadAgain, type DataOpsReads } from './useReadAgain';

const list = vi.fn();
const counts = vi.fn();
type OwnAct = DataOpsReads['own'][number];
const idle: OwnAct = { requestId: null, data: null, error: null, errorCode: null };

interface Drawn {
  own: OwnAct;
  listed: string | undefined;
}
const draw = (own: OwnAct = idle) =>
  renderHook(
    (props: Drawn) => useReadAgain({ list, counts, listed: props.listed, own: [props.own] }),
    { initialProps: { own, listed: 'one' } as Drawn },
  );
const post = (type: string, payload: unknown, correlationId?: string): void => {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { id: 'm-1', type, timestamp: 1, correlationId, payload },
      }),
    );
  });
};
const ended = (operationId: string): void =>
  post('operation:completed', { operationId, result: {} });
const reads = (): [number, number] => [list.mock.calls.length, counts.mock.calls.length];

beforeEach(() => {
  list.mockClear();
  counts.mockClear();
});

describe('useReadAgain', () => {
  it('reads once for an act of the page, answered and told as ended', () => {
    const sent = { ...idle, requestId: 'run-1' };
    const { rerender } = draw(sent);
    ended('run-1');
    expect(reads()).toEqual([0, 0]);
    rerender({ own: { ...sent, data: { status: 'success' } }, listed: 'one' });
    expect(reads()).toEqual([1, 1]);
    // Drawn again on the same answer, there is nothing new to read.
    rerender({ own: { ...sent, data: null }, listed: 'one' });
    expect(reads()).toEqual([1, 1]);
  });

  it('reads again at the end of a run the page stopped waiting for', () => {
    const waited = { ...idle, requestId: 'run-1' };
    const { rerender } = draw(waited);
    rerender({ own: { ...waited, error: 'No answer in time' }, listed: 'one' });
    expect(reads()).toEqual([1, 1]);
    ended('run-1');
    expect(reads()).toEqual([2, 2]);
  });

  it('reads for the refusal of an act once, its run told as failed after it', () => {
    const sent = { ...idle, requestId: 'run-1' };
    const { rerender } = draw(sent);
    rerender({ own: { ...sent, error: 'Refused', errorCode: 'REFUSED' }, listed: 'one' });
    post('operation:failed', { operationId: 'run-1', error: 'Refused', retryable: false });
    expect(reads()).toEqual([1, 1]);
  });

  it('counts again on the way back only once the list says otherwise', () => {
    const { rerender } = draw();
    post('panel:visibility', { visible: false });
    post('panel:visibility', { visible: true });
    expect(reads()).toEqual([1, 0]);
    rerender({ own: idle, listed: 'one' });
    expect(reads()).toEqual([1, 0]);
    rerender({ own: idle, listed: 'one, two' });
    expect(reads()).toEqual([1, 1]);
    // Said once: a list that changes with nobody back is not counted for.
    rerender({ own: idle, listed: 'two' });
    expect(reads()).toEqual([1, 1]);
  });

  it('leaves the counts of another org picked meanwhile to the page, which asks for them', () => {
    const { rerender } = draw();
    post('panel:visibility', { visible: false });
    post('panel:visibility', { visible: true });
    rerender({ own: idle, listed: undefined });
    rerender({ own: idle, listed: 'of the other org' });
    expect(reads()).toEqual([1, 0]);
  });
});
