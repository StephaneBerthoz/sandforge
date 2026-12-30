import { describe, expect, it } from 'vitest';
import type { MaskingHistoryObject } from '@sandforge/shared';

import {
  historyAskedFor,
  historyDeletable,
  mayHoldCommentedPosts,
  NOTHING_DELETED,
} from './fieldHistoryChoice';

const lines: MaskingHistoryObject = {
  objectApiName: 'Contact',
  historyObject: 'ContactHistory',
  trackedFields: ['Email'],
  rows: 3,
  deletable: true,
};
const posts: MaskingHistoryObject = {
  objectApiName: 'Contact',
  historyObject: 'ContactFeed',
  feed: true,
  trackedFields: ['LastName'],
  rows: 2,
  commented: 1,
  deletable: true,
};
const BOTH = { history: true, commentedPosts: true };

describe('historyAskedFor', () => {
  it('asks for nothing until a box is ticked, and for the commented posts only beside the history', () => {
    expect(historyAskedFor(NOTHING_DELETED, [lines, posts])).toEqual({});
    expect(historyAskedFor({ ...BOTH, history: false }, [lines, posts])).toEqual({});
    expect(historyAskedFor({ ...BOTH, commentedPosts: false }, [lines, posts])).toEqual({
      purgeHistory: true,
    });
    expect(historyAskedFor(BOTH, [lines, posts])).toEqual({
      purgeHistory: true,
      purgeCommentedPosts: true,
    });
  });

  it('asks for no commented post where the org said there is none', () => {
    const none = { ...posts, commented: undefined };
    expect(historyAskedFor(BOTH, [lines, none])).toEqual({ purgeHistory: true });
    expect(mayHoldCommentedPosts([lines, none])).toBe(false);
    // Not all read, or not read: there may be some.
    expect(mayHoldCommentedPosts([{ ...none, atLeast: true }])).toBe(true);
    expect(mayHoldCommentedPosts([{ ...none, rows: undefined }])).toBe(true);
    expect(mayHoldCommentedPosts(undefined)).toBe(false);
  });

  it('asks for nothing where a line or a post it would leave cannot be deleted', () => {
    const closed = { ...posts, deletable: false };
    expect(historyDeletable([lines, closed])).toBe(false);
    expect(historyAskedFor(BOTH, [lines, closed])).toEqual({});
    // A feed that holds none asks for no right.
    expect(historyDeletable([lines, { ...closed, rows: 0 }])).toBe(true);
    expect(historyDeletable(undefined)).toBe(true);
  });
});
