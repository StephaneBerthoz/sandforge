import { beforeAll, describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import '../../i18n';
import { SyncNoteLines } from './SyncNoteLines';
import { loadHintWords } from '../../hooks/useHintWords';

// The words of a hint, fetched by the first one shown, are in.
beforeAll(async () => {
  await loadHintWords();
});

describe('SyncNoteLines', () => {
  it('says each note of a run on a line of its own', () => {
    render(
      <SyncNoteLines
        notes={[
          '3 tracked changes left out: the platform writes them itself.',
          'The watermark could not be saved, so the next run reads from the previous one: ENOSPC',
        ]}
        testId="notes"
      />,
    );
    const lines = within(screen.getByTestId('notes')).getAllByRole('listitem');
    expect(lines.map((line) => line.textContent)).toEqual([
      '3 tracked changes left out: the platform writes them itself.',
      'The watermark could not be saved, so the next run reads from the previous one: ENOSPC',
    ]);
  });

  it('explains one whose code the panel knows', () => {
    render(
      <SyncNoteLines
        notes={['1 file could not be copied: STORAGE_LIMIT_EXCEEDED: storage limit exceeded']}
        testId="notes"
      />,
    );
    expect(within(screen.getByTestId('notes')).getByTestId('error-hint')).toBeDefined();
  });
});
