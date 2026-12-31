import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { actNote } from '@sandforge/shared';
import '../../i18n';
import { ActNotesPart } from './ActNotesPart';

const ASLEEP = actNote('The org is asleep.');
const KEPT = actNote(
  '2 Contact record(s) the rewind had given back were changed by someone since it stopped: what ' +
    'they typed is kept, and Undo gives that back, not the values from before the rewind.',
);

describe('ActNotesPart', () => {
  it('draws the notes of an act, less those the page says in a place of its own', async () => {
    render(
      <ActNotesPart notices={[ASLEEP, KEPT]} saidAbove={['actNotes.typedKept']} testId="notes" />,
    );
    const drawn = await screen.findByTestId('notes');
    expect(drawn.textContent).toContain('The org is asleep.');
    expect(drawn.textContent).not.toContain('Contact');
  });

  it('draws nothing for an act that noted none, or none the page does not say', () => {
    const { container, rerender } = render(<ActNotesPart notices={undefined} testId="notes" />);
    expect(container.innerHTML).toBe('');
    rerender(<ActNotesPart notices={[KEPT]} saidAbove={['actNotes.typedKept']} testId="notes" />);
    expect(container.innerHTML).toBe('');
  });
});
