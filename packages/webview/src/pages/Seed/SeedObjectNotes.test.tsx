import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { hasNotes, SeedObjectNotes } from './SeedObjectNotes';

const NOTE =
  'Contact: Ledger_Trigger hit Too many SOQL queries on a call of 150: sent 75 at a time, 3 calls more.';

describe('SeedObjectNotes', () => {
  it('lists each note of an object, in the order the run said them', () => {
    render(
      <SeedObjectNotes result={{ notes: [NOTE, 'and a second note'] }} testId="notes-Contact" />,
    );

    const items = screen.getByTestId('notes-Contact').querySelectorAll('li');
    expect([...items].map((item) => item.textContent)).toEqual([NOTE, 'and a second note']);
  });

  it('says nothing of an object with no note', () => {
    const { container } = render(<SeedObjectNotes result={{}} testId="notes-Contact" />);

    expect(container.innerHTML).toBe('');
    expect(hasNotes({})).toBe(false);
    expect(hasNotes({ notes: [] })).toBe(false);
    expect(hasNotes({ notes: [NOTE] })).toBe(true);
  });
});
