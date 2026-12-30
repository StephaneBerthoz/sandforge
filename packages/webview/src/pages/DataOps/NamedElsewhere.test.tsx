import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { MaskingHistoryObject } from '@sandforge/shared';
import '../../i18n';
import { FieldHistoryNotice, FieldHistoryResult } from './FieldHistory';
import { historyAskedFor } from './fieldHistoryChoice';

const lines: MaskingHistoryObject = {
  objectApiName: 'Case',
  historyObject: 'CaseHistory',
  elsewhere: true,
  trackedFields: ['ContactId'],
  rows: 4,
  deletable: true,
};
const posts: MaskingHistoryObject = {
  ...lines,
  historyObject: 'CaseFeed',
  feed: true,
  rows: 1,
  commented: 1,
  atLeast: true,
};
const own: MaskingHistoryObject = {
  objectApiName: 'Contact',
  historyObject: 'ContactHistory',
  trackedFields: ['Email'],
  rows: 2,
  deletable: true,
};
const text = (id: string): string => screen.getByTestId(id).textContent ?? '';

describe('what other records say of a person erased', () => {
  it('is said per object, with the lookups that said it and the posts people commented on', () => {
    render(<FieldHistoryNotice history={[lines, posts]} act="erasure" testId="h" />);
    expect(text('h-elsewhere-Case')).toBe(
      'Case: 4 lines of its field history (CaseHistory) name this person, from changes of ContactId.',
    );
    expect(text('h-elsewhere-Case-feed')).toBe(
      'Case: 1 post of its feed (CaseFeed) names this person, from a change of ContactId. ' +
        '1 of them has comments of people. The last ones alone were read: there may be more.',
    );
    expect(screen.queryByText('Field history')).toBeNull();
  });

  it('goes by the box of the history, which says what it deletes', () => {
    const onPurgeChange = vi.fn();
    const { rerender } = render(
      <FieldHistoryNotice
        history={[lines]}
        onPurgeChange={onPurgeChange}
        act="erasure"
        testId="h"
      />,
    );
    expect(text('h')).toContain('Then delete what other records say of this person');
    expect(text('h')).toContain('a later erasure no longer finds them all');
    fireEvent.click(screen.getByTestId('h-purge'));
    expect(onPurgeChange).toHaveBeenCalledWith({ history: true, commentedPosts: false });
    expect(historyAskedFor({ history: true, commentedPosts: true }, [lines])).toEqual({
      purgeHistory: true,
    });

    rerender(
      <FieldHistoryNotice
        history={[own, lines, posts]}
        purge={{ history: true, commentedPosts: false }}
        onPurgeChange={onPurgeChange}
        act="erasure"
        testId="h"
      />,
    );
    expect(text('h')).toContain('overwrites, the posts of its feed, and what other records say');
    expect(screen.getByTestId('h-purge-commented')).not.toBeNull();
  });

  it('counts apart those found by the name alone, in the review and beside the box, before anything goes', () => {
    render(
      <FieldHistoryNotice
        history={[
          { ...lines, byNameAlone: 2 },
          { ...posts, byNameAlone: 1 },
        ]}
        onPurgeChange={vi.fn()}
        act="erasure"
        testId="h"
      />,
    );
    expect(text('h-elsewhere-Case')).toContain(
      '2 of them hold a name and no Id: they may be about someone else of that name.',
    );
    expect(text('h-elsewhere-Case-feed')).toContain('1 of them holds a name and no Id');
    expect(text('h')).toContain(
      '3 of these lines and posts were found by the name alone: they go too, even those about ' +
        'someone else of that name.',
    );
  });

  it('offers no box where the user may not delete it, and says what lets them', () => {
    render(
      <FieldHistoryNotice
        history={[own, { ...lines, deletable: false }]}
        onPurgeChange={vi.fn()}
        act="erasure"
        testId="h"
      />,
    );
    expect(screen.queryByTestId('h-purge')).toBeNull();
    expect(screen.getByTestId('h-not-deletable')).not.toBeNull();
  });

  it('says what was not read, which takes no box away', () => {
    const unread = {
      ...{ ...lines, rows: undefined, deletable: false },
      unread:
        "INVALID_FIELD: \nSELECT Id, CaseId, Field, OldValue\n                   ^\nERROR at Row:1:Column:19\nNo such column 'Field' on entity 'CaseHistory'. If you are attempting to use a custom field, be sure to append the '__c' after the custom field name.",
    };
    const all = {
      ...{ ...unread, objectApiName: 'Contact', historyObject: '' },
      unread: 'No access to Chatter.',
    };
    render(
      <FieldHistoryNotice
        history={[own, unread, all]}
        onPurgeChange={vi.fn()}
        act="erasure"
        testId="h"
      />,
    );
    expect(text('h-elsewhere-Case')).toMatch(
      /was not read\. The user SandForge connects to this org as does not see the field Field of CaseHistory \(INVALID_FIELD\)\./,
    );
    expect(text('h-elsewhere-Case')).not.toMatch(/SELECT|\^|Row:/);
    expect(text('h-elsewhere-Contact')).toMatch(
      /^What other records say of this person was not .*The org said: No access to Chatter\.$/,
    );
    expect(screen.getByTestId('h-purge')).not.toBeNull();
  });

  it('is said deleted, or left, once the erasure is done', () => {
    const about = {
      objectApiName: 'Case',
      historyObject: 'CaseHistory',
      elsewhere: true as const,
      trackedFields: ['ContactId'],
    };
    const { rerender } = render(
      <FieldHistoryResult
        run={{ purge: true, objects: [{ ...about, deleted: 3, refused: 1, left: 1 }] }}
        testId="r"
      />,
    );
    expect(text('r-elsewhere-Case')).toBe(
      'CaseHistory: 3 deleted, 1 refused by the org, 1 left holding a value',
    );
    rerender(
      <FieldHistoryResult run={{ purge: false, objects: [{ ...about, left: 4 }] }} testId="r" />,
    );
    expect(text('r-elsewhere-Case')).toBe('CaseHistory: 4 lines or posts still name this person.');
  });
});
