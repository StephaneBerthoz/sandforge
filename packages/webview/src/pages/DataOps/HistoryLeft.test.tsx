import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import { HistoryLeft } from './HistoryLeft';

const lines = { objectApiName: 'Contact', historyObject: 'ContactHistory' };
const feed = { objectApiName: 'Contact', historyObject: 'ContactFeed', feed: true as const };
const said = (id: string): string =>
  screen.getByTestId(`masking-verify-history-${id}`).textContent ?? '';

describe('HistoryLeft', () => {
  it('says the lines of field history that still hold a masked value, none, or why it was not read', () => {
    const { rerender } = render(<HistoryLeft history={{ ...lines, left: 1 }} />);
    expect(said('Contact')).toBe(
      'Contact: 1 line of field history (ContactHistory) still holds a value of a masked field.',
    );
    rerender(<HistoryLeft history={{ ...lines, left: 0 }} />);
    expect(said('Contact')).toContain('no line of field history (ContactHistory)');
    rerender(<HistoryLeft history={{ objectApiName: 'Contact', notTracked: true }} />);
    expect(said('Contact')).toBe('Contact: keeps no field history.');
    rerender(<HistoryLeft history={{ ...lines, unread: 'MAX_REQUESTS' }} />);
    expect(said('Contact')).toContain('was not read (MAX_REQUESTS)');
  });

  it('says the posts of the feed that still hold one, what deletes them, and those people commented on', () => {
    const { rerender } = render(<HistoryLeft history={{ ...feed, left: 3, commented: 1 }} />);
    expect(said('Contact-feed')).toBe(
      'Contact: 3 posts of its feed (ContactFeed) still hold a value of a masked field. A run ' +
        'that deletes the field history deletes them too. 1 of them has comments of people: it ' +
        'goes only with the second box of that run.',
    );
    expect(screen.getByTestId('masking-verify-history-Contact-feed').className).toContain('error');
    rerender(<HistoryLeft history={{ ...feed, left: 0 }} />);
    expect(said('Contact-feed')).toBe(
      'Contact: no post of its feed (ContactFeed) holds a value of a masked field.',
    );
    rerender(<HistoryLeft history={{ ...feed, unread: 'MAX_REQUESTS' }} />);
    expect(said('Contact-feed')).toBe('Contact: its feed was not read (MAX_REQUESTS).');
  });
});
