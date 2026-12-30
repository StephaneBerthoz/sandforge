import { beforeEach, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import {
  useNoteRunDeletion,
  useRunDeletion,
  useRunDeletionStore,
  type RunDeletion,
} from './useRunDeletionStore';

const WHOLE: RunDeletion = { at: '2026-12-30T10:00:00.000Z', whole: true };

describe('useRunDeletionStore', () => {
  beforeEach(() => useRunDeletionStore.setState({ byRun: {} }));

  it('gives the results of a run what the card that removes it noted, and no other run', () => {
    const read = renderHook(() => [useRunDeletion('run-1'), useRunDeletion('run-2')]);
    expect(read.result.current).toEqual([undefined, undefined]);

    renderHook(() => useNoteRunDeletion('run-1', { ...WHOLE, callSettled: true }));

    expect(read.result.current).toEqual([{ ...WHOLE, callSettled: true }, undefined]);
  });

  it('keeps what was noted while a card has not read the run, and drops it once it reads none', () => {
    act(() => useRunDeletionStore.getState().note('run-1', WHOLE));
    const card = renderHook(
      ({ deletion }: { deletion: RunDeletion | 'none' | undefined }) =>
        useNoteRunDeletion('run-1', deletion),
      { initialProps: { deletion: undefined as RunDeletion | 'none' | undefined } },
    );
    expect(useRunDeletionStore.getState().byRun['run-1']).toEqual(WHOLE);

    card.rerender({ deletion: 'none' });
    expect(useRunDeletionStore.getState().byRun).toEqual({});
  });

  it('draws nothing again for a deletion noted twice alike', () => {
    act(() => useRunDeletionStore.getState().note('run-1', WHOLE));
    const before = useRunDeletionStore.getState();
    act(() => useRunDeletionStore.getState().note('run-1', { ...WHOLE }));
    expect(useRunDeletionStore.getState()).toBe(before);

    act(() => useRunDeletionStore.getState().note('run-1', { ...WHOLE, whole: false }));
    expect(useRunDeletionStore.getState().byRun['run-1']?.whole).toBe(false);
  });
});
