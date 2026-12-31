import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { actNote } from '@sandforge/shared';
import '../../i18n';
import { ActNotes } from './ActNotes';

describe('ActNotes', () => {
  it('lists what the act noted under a heading of its own, in words', () => {
    render(
      <ActNotes
        notices={[
          actNote(
            'The checkpoint could not be told when the rewind ended (EACCES): its list may not ' +
              'offer to undo it.',
          ),
          actNote('The org is asleep.'),
        ]}
        testId="notes"
      />,
    );
    const region = screen.getByRole('region', { name: 'Also noted' });
    expect(region).toBe(screen.getByTestId('notes'));
    expect(
      within(region)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'The checkpoint could not be told when the rewind ended (EACCES): its list may not offer ' +
        'to undo it.',
      'The org is asleep.',
    ]);
  });
});
