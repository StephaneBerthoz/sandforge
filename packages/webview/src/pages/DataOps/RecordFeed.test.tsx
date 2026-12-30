import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { MaskingHistoryObject, MaskingHistoryRunObject } from '@sandforge/shared';
import '../../i18n';
import { FieldHistoryResult } from './FieldHistory';
import { RecordFeedNotice, RecordFeedResult } from './RecordFeed';

const posts: MaskingHistoryObject = {
  objectApiName: 'Contact',
  historyObject: 'ContactFeed',
  feed: true,
  trackedFields: ['FirstName', 'LastName'],
  rows: 2000,
  deletable: true,
};
const run: MaskingHistoryRunObject = {
  objectApiName: 'Contact',
  historyObject: 'ContactFeed',
  feed: true,
  trackedFields: ['LastName'],
};
const text = (id: string): string => screen.getByTestId(id).textContent ?? '';

describe('RecordFeedNotice', () => {
  it('says at least past the posts read, those people commented on, and those of another field too', () => {
    render(
      <RecordFeedNotice
        feeds={[{ ...posts, atLeast: true, commented: 12, withOtherFields: 1 }]}
        testId="f"
      />,
    );
    expect(text('f-Contact-feed')).toContain('At least 2,000 posts already hold their values');
    expect(text('f-Contact-feed')).toContain('12 of them have comments of people.');
    expect(text('f-Contact-feed')).toContain('1 of them also says the change of a field');
  });

  it('says a feed not read, with what the org said', () => {
    const unread = { ...posts, trackedFields: [], rows: undefined, unread: 'no access to Chatter' };
    render(<RecordFeedNotice feeds={[unread]} testId="f" />);
    expect(text('f-Contact-feed')).toContain('hold values of what is written is not known');
    expect(text('f-Contact-feed')).toContain('The org said: no access to Chatter');
  });

  it('says a count that failed in the interface language, with what to do', () => {
    const unread = 'its posts were not counted: QUERY_TIMEOUT';
    render(<RecordFeedNotice feeds={[{ ...posts, rows: undefined, unread }]} testId="f" />);
    expect(text('f-Contact-feed')).toContain(
      'Its posts could not be counted: There is too much for Salesforce to read at once (QUERY_TIMEOUT).',
    );
    expect(text('f-Contact-feed')).not.toContain('The org said');
  });
});

describe('RecordFeedResult', () => {
  it('says the posts deleted with their comments, kept for them, refused with the right it takes, and not reached', () => {
    render(
      <RecordFeedResult
        feeds={[
          {
            ...run,
            ...{ deleted: 9, refused: 1, left: 3, commented: 2, commentsDeleted: 1, notReached: 5 },
          },
        ]}
        testId="r"
      />,
    );
    const said = text('r-Contact-feed');
    expect(said).toContain('ContactFeed: 9 deleted, 1 refused by the org, 3 left holding a value');
    expect(said).toContain('1 comment was deleted with its post.');
    expect(said).toContain('2 of those left are kept because people commented on them');
    expect(said).toContain('The feed of 5 masked records was not reached');
    expect(said).toContain('Moderate Chatter');
  });

  it('says not known, never none left, of the records whose posts the org would not read', () => {
    const { rerender } = render(
      <RecordFeedResult
        feeds={[{ ...run, deleted: 0, refused: 0, notRead: 200, unread: 'QUERY_TIMEOUT' }]}
        testId="r"
      />,
    );
    expect(text('r-Contact-feed')).toContain('ContactFeed: 0 deleted, 0 refused by the org');
    expect(text('r-Contact-feed')).not.toContain('left holding a value');
    expect(text('r-Contact-feed')).toContain(
      'Whether the feed of 200 records still holds a value is not known',
    );
    expect(text('r-Contact-feed')).toContain('QUERY_TIMEOUT');
    rerender(<RecordFeedResult feeds={[{ ...run, deleted: 5, left: 1, notRead: 1 }]} testId="r" />);
    expect(text('r-Contact-feed')).toContain('5 deleted, 0 refused by the org, 1 left holding');
    expect(text('r-Contact-feed')).toContain('Whether the feed of 1 record still holds a value');
    rerender(
      <RecordFeedResult feeds={[{ ...run, left: 3, atLeast: true, notRead: 40 }]} testId="r" />,
    );
    expect(text('r-Contact-feed')).toContain('at least 3 posts still hold a value');
    expect(text('r-Contact-feed')).toContain('Whether the feed of 40 records still holds a value');
  });

  it('says of an act that deleted none the posts it left, and the box that deletes them', () => {
    render(
      <FieldHistoryResult run={{ purge: false, objects: [{ ...run, left: 3 }] }} testId="r" />,
    );
    expect(screen.getByRole('status').textContent).toBe(
      'Posts of the feed leftContactFeed: 3 posts still hold a value of a field just written ' +
        'over.3 of them say changes made otherwise.The box that deletes the field history deletes ' +
        'them too.',
    );
  });

  it('says of the posts the act made where the user may not delete one what it takes, and no box', () => {
    const own = { ...run, left: 3, made: 3, madeBecause: ['refused' as const] };
    render(
      <FieldHistoryResult
        run={{ purge: true, objects: [{ ...own, notDeletable: true }] }}
        testId="r"
      />,
    );
    expect(text('r-Contact-feed')).toContain('ContactFeed: 3 posts still hold a value');
    expect(text('r-Contact-feed')).toContain('This user cannot delete these posts');
    expect(text('r-Contact-feed')).not.toContain('The box');
  });

  it('says apart the posts the act made itself, and why each was', () => {
    const { rerender } = render(
      <RecordFeedResult
        feeds={[{ ...run, left: 3, made: 2, madeBecause: ['refused', 'held'] }]}
        testId="r"
      />,
    );
    expect(text('r-Contact-feed')).toContain(
      '2 of them were made by what was just written: the org refuses its SOAP API to this user, ' +
        'the only way to write with no post and a text is redacted only where nobody changed',
    );
    expect(text('r-Contact-feed')).toContain('1 of them says a change made otherwise.');
    rerender(
      <RecordFeedResult
        feeds={[{ ...run, left: 2, made: 2, madeBecause: ['character'] }]}
        testId="r"
      />,
    );
    expect(text('r-Contact-feed')).toContain('a value holds a character');
    expect(text('r-Contact-feed')).not.toContain('made otherwise');
  });

  it('says at least past the records it counted, and what it could not tell', () => {
    const { rerender } = render(
      <RecordFeedResult feeds={[{ ...run, left: 1, atLeast: true }]} testId="r" />,
    );
    expect(text('r-Contact-feed')).toContain('at least 1 post still holds a value');
    rerender(<RecordFeedResult feeds={[{ ...run, unread: 'closed' }]} testId="r" />);
    expect(text('r-Contact-feed')).toContain('is not known');
    expect(text('r-Contact-feed')).toContain('The org said: closed');
  });
});
