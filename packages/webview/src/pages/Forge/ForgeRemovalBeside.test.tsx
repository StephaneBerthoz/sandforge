import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import type { BaseMessage } from '@sandforge/shared';
import '../../i18n';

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

import { ForgeRemovalBeside } from './ForgeRemovalBeside';
import { ForgeRunRemovalConfirm } from './ForgeRunRemovalView';

/** The questions sent, as the extension reads them. */
const asked = (): Array<BaseMessage & { payload: Record<string, unknown> }> =>
  mockPostMessage.mock.calls
    .map(
      ([sent]) => (sent as { payload: BaseMessage & { payload: Record<string, unknown> } }).payload,
    )
    .filter((message) => message.type === 'forge:undo-beside:request');

/** The extension's answer to the last question. */
function answer(type: string, payload: Record<string, unknown>): void {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          id: 'resp-beside',
          type,
          timestamp: Date.now(),
          correlationId: asked().at(-1)?.id,
          payload,
        },
      }),
    );
  });
}

describe('what a removal of one part takes from under the records of the other', () => {
  beforeEach(() => mockPostMessage.mockClear());

  it('is asked for the run named, and counted by object, in a region a screen reader says', () => {
    render(<ForgeRemovalBeside forgeId="run-2" />);
    expect(asked().map(({ payload }) => payload)).toEqual([{ forgeId: 'run-2' }]);
    expect(screen.getByRole('status').textContent).toBe('');

    answer('forge:undo-beside:response', {
      forgeId: 'run-2',
      under: [
        { objectApiName: 'OrderItem', count: 1200, objects: ['Order'] },
        { objectApiName: 'Quote', count: 1, objects: ['Opportunity'] },
      ],
      unread: ['Contract'],
    });

    expect(screen.getByTestId('forge-removal-beside-OrderItem').textContent).toBe(
      "1,200 OrderItem records of this part hang from records of the run's other part changed " +
        'since (Order), and are deleted all the same, but for those a record that stays depends on. What ' +
        'they hang from stays, without them.',
    );
    expect(screen.getByTestId('forge-removal-beside-Quote').textContent).toBe(
      "1 Quote record of this part hangs from a record of the run's other part changed since " +
        '(Opportunity), and is deleted all the same, unless a record that stays depends on it. What it ' +
        'hangs from stays, without it.',
    );
    expect(screen.getByRole('status').textContent).toContain(
      "What is deleted from under the Contract records of the run's other part is not counted",
    );
  });

  it('draws no line for a run of one part', () => {
    render(<ForgeRemovalBeside forgeId="run-1" />);

    answer('forge:undo-beside:response', { forgeId: 'run-1', under: [], unread: [] });

    expect(screen.getByRole('status').textContent).toBe('');
  });

  it('says a read that failed, with its reason', () => {
    render(<ForgeRemovalBeside forgeId="run-2" again />);
    expect(asked().map(({ payload }) => payload)).toEqual([{ forgeId: 'run-2', again: true }]);

    answer('forge:undo-beside:error', {
      message: 'the org did not answer',
      code: 'TIMEOUT',
      retryable: true,
    });

    expect(screen.getByTestId('forge-removal-beside-error').textContent).toBe(
      "What is deleted from under the records of the run's other part could not be counted: the org did not answer",
    );
  });

  it('is asked by the removal’s confirmation, not before it opens, and again once what changed since goes too', () => {
    const confirm = (open: boolean, includeChanged = false) => (
      <ForgeRunRemovalConfirm
        run={open ? ({ forgeId: 'run-2', idRemapCreated: [], idRemapTable: {} } as never) : null}
        org="DEV-SANDBOX"
        includeChanged={includeChanged}
        onIncludeChangedChange={() => undefined}
        onClose={() => undefined}
        onConfirm={() => undefined}
      />
    );
    const { rerender } = render(confirm(false));
    expect(asked()).toEqual([]);

    rerender(confirm(true));

    expect(asked().map(({ payload }) => payload)).toEqual([{ forgeId: 'run-2' }]);
    answer('forge:undo-beside:response', {
      forgeId: 'run-2',
      under: [{ objectApiName: 'Quote', count: 1, objects: ['Opportunity'] }],
      unread: [],
    });
    expect(screen.queryByTestId('forge-removal-beside-Quote')).not.toBeNull();

    rerender(confirm(true, true));

    expect(asked().at(-1)?.payload).toEqual({ forgeId: 'run-2', includeChanged: true });
    // What was counted without them is not left on screen meanwhile.
    expect(screen.queryByTestId('forge-removal-beside-Quote')).toBeNull();
  });
});
