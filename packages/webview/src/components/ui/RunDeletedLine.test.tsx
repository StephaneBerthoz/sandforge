import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import { useRunDeletionStore, type RunDeletion } from '../../stores/useRunDeletionStore';
import { formatStoredDate } from '../../utils/formatters';
import { RunDeletedLine } from './RunDeletedLine';

const AT = '2026-12-30T10:00:00.000Z';
const DATE = formatStoredDate(AT, 'yyyy-MM-dd HH:mm');

const said = (deletion: RunDeletion): string | null => {
  useRunDeletionStore.setState({ byRun: { 'run-1': deletion } });
  const { unmount } = render(<RunDeletedLine runId="run-1" testId="deleted" />);
  const text = screen.getByTestId('deleted').textContent;
  unmount();
  return text;
};

describe('RunDeletedLine', () => {
  beforeEach(() => useRunDeletionStore.setState({ byRun: {} }));

  it('says nothing of a run no removal took records of', () => {
    const { container, rerender } = render(<RunDeletedLine runId="run-1" testId="deleted" />);
    expect(container.textContent).toBe('');
    rerender(<RunDeletedLine runId={undefined} testId="deleted" />);
    expect(container.textContent).toBe('');
  });

  it('says when the records went, and that what follows is no more what the org holds', () => {
    expect(said({ at: AT, whole: true })).toBe(
      `The records this run created were deleted on ${DATE}: what follows is what the run did, ` +
        'no longer what the org holds.',
    );
  });

  it('sends to the deletion for what it left', () => {
    expect(said({ at: AT, whole: false })).toBe(
      `Part of the records this run created were deleted on ${DATE}, and its deletion, on this ` +
        'page, says what stays: what follows is what the run did.',
    );
  });

  it('says undone of a run that also wrote over or deleted records', () => {
    expect(said({ at: AT, whole: true, gaveBack: true })).toContain(
      `What this run wrote was undone on ${DATE}`,
    );
    expect(said({ at: AT, whole: false, gaveBack: true })).toContain(
      `Part of what this run wrote was undone on ${DATE}`,
    );
  });

  it('reads a date it cannot tell as unknown', () => {
    expect(said({ at: 'not a date', whole: true })).not.toContain('Invalid');
  });
});
