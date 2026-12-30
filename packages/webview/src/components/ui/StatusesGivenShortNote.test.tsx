import { beforeAll, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import i18n from '../../i18n';
import { StatusesGivenShortNote } from './StatusesGivenShortNote';

const order = (records: number) => ({
  objectApiName: 'Order',
  lacking: 'OrderItem',
  records,
  named: [
    { id: '801000000000001AAA', lacks: 1 },
    { id: '801000000000002AAA', lacks: 2 },
  ],
});

describe('StatusesGivenShortNote', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('en');
  });

  it('names the records given their status without all of their rows, and how to make them whole', () => {
    render(<StatusesGivenShortNote entries={[order(2)]} testId="short" />);

    const note = screen.getByTestId('short');
    expect(note.querySelector('li')?.textContent).toBe(
      'Order: 2 records got their status back but lack OrderItem records they have in the ' +
        'source: 801000000000001AAA, 801000000000002AAA.',
    );
    expect(note.querySelector('p')?.textContent).toContain('set each one back to a draft');
    expect(note.querySelector('p')?.textContent).not.toContain('clone');
  });

  it('counts those it does not name, and offers the removal where there is one', () => {
    render(<StatusesGivenShortNote entries={[order(6)]} removable testId="short" />);

    const note = screen.getByTestId('short');
    expect(note.textContent).toContain('801000000000002AAA (+4).');
    expect(note.textContent).toContain('delete what this clone created and clone again');
  });

  it('names apart those whose rows the source would not count, with what to do of them', () => {
    const uncounted = { ...order(0), named: [], notCounted: 3 };
    const { rerender } = render(<StatusesGivenShortNote entries={[uncounted]} testId="short" />);

    // Not known to lack any: nothing tells to set them back to a draft.
    expect(screen.getByTestId('short').textContent).toBe(
      'Order: 3 records got their status back, and the source org would not say how many ' +
        'OrderItem records it holds for them: this run read only part of them. Compare them with ' +
        'the source.',
    );

    rerender(<StatusesGivenShortNote entries={[{ ...order(2), notCounted: 1 }]} testId="short" />);
    const lines = [...screen.getByTestId('short').querySelectorAll('li')];
    expect(lines.map((line) => line.textContent)).toEqual([
      expect.stringContaining('2 records got their status back but lack OrderItem'),
      expect.stringContaining('1 record got its status back, and the source org would not say'),
    ]);
  });

  it('is nothing when every record is whole', () => {
    const { container } = render(<StatusesGivenShortNote entries={[]} testId="short" />);
    expect(container.innerHTML).toBe('');
  });
});
