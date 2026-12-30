import React from 'react';
import { describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { MaskingHistoryRunObject, RemovalOutcome } from '@sandforge/shared';
import '../../i18n';
import { FieldHistoryResult } from './FieldHistory';
import { RemovalOutcomeView } from './RemovalPlanView';

/**
 * What an erasure ends on, walked count by count: each one that is not zero
 * in its answer has its words on the page.
 */

const SEVEN = 7;

/** Whether what is rendered says seven of something. */
function saysSeven(shown: React.ReactElement): boolean {
  const { container } = render(shown);
  // Each line apart: the end of one is no part of the number that begins the next.
  const said = container.innerHTML.replace(/<[^>]*>/g, ' ');
  cleanup();
  return /(?<![\d.,])7(?![\d.,]*\d)/.test(said);
}

describe('the records an erasure overwrote or deleted', () => {
  const COUNTS: Record<'done' | 'failed', Partial<RemovalOutcome>> = {
    done: { done: SEVEN },
    failed: { failed: SEVEN },
  };
  const outcome = (counts: Partial<RemovalOutcome>): RemovalOutcome => ({
    ...{ status: 'partial', done: 0, failed: 0, objects: [], errors: [] },
    ...counts,
  });

  it.each(['delete', 'anonymize'] as const)('are each said, in the mode %s', (mode) => {
    expect(saysSeven(<RemovalOutcomeView mode={mode} outcome={outcome({})} />)).toBe(false);
    for (const [name, counts] of Object.entries(COUNTS)) {
      const shown = <RemovalOutcomeView mode={mode} outcome={outcome(counts)} />;
      expect(saysSeven(shown), name).toBe(true);
    }
  });
});

describe('the lines and the posts that kept what it overwrote', () => {
  type Counted = {
    [K in keyof MaskingHistoryRunObject]-?: Exclude<
      MaskingHistoryRunObject[K],
      undefined
    > extends number
      ? K
      : never;
  }[keyof MaskingHistoryRunObject];
  type Counts = Partial<MaskingHistoryRunObject>;

  const about = {
    objectApiName: 'Contact',
    historyObject: 'ContactHistory',
    trackedFields: ['Email'],
  };
  const feed = { ...about, historyObject: 'ContactFeed', feed: true as const };
  const went = { deleted: 0, refused: 0, left: 0 };
  const saysIt = (object: MaskingHistoryRunObject, purge: boolean): boolean =>
    saysSeven(<FieldHistoryResult run={{ purge, objects: [object] }} testId="h" />);

  const LINES: Record<Exclude<Counted, 'commented' | 'made' | 'commentsDeleted'>, Counts> = {
    deleted: { deleted: SEVEN },
    refused: { refused: SEVEN },
    left: { left: SEVEN },
    notReached: { notReached: SEVEN },
    notRead: { notRead: SEVEN },
  };
  const POSTS: Record<Exclude<Counted, 'made'>, Counts> = {
    ...LINES,
    commented: { left: 9, commented: SEVEN },
    commentsDeleted: { commentsDeleted: SEVEN },
  };
  const ELSEWHERE: Record<Exclude<Counted, 'made' | 'notReached' | 'notRead'>, Counts> = {
    deleted: { deleted: SEVEN },
    refused: { refused: SEVEN },
    left: { left: SEVEN },
    commented: { left: 9, commented: SEVEN },
    commentsDeleted: { commentsDeleted: SEVEN },
  };

  it.each(Object.entries(LINES))('have words for %s, of field history', (_, counts) => {
    expect(saysIt({ ...about, ...went }, true)).toBe(false);
    expect(saysIt({ ...about, ...went, ...counts }, true)).toBe(true);
  });

  it.each(Object.entries(POSTS))('have words for %s, of the feed', (_, counts) => {
    expect(saysIt({ ...feed, ...went }, true)).toBe(false);
    expect(saysIt({ ...feed, ...went, ...counts }, true)).toBe(true);
  });

  it.each(Object.entries(ELSEWHERE))('have words for %s, on other records', (_, counts) => {
    expect(saysIt({ ...about, ...went, elsewhere: true, ...counts }, true)).toBe(true);
  });

  /** Of a stop, what it did not come to is counted among what was not read. */
  type Left = Exclude<Counted, 'deleted' | 'refused' | 'commentsDeleted' | 'notReached'>;
  const LEFT: Record<Left, Counts> = {
    left: { left: SEVEN },
    commented: { left: 9, commented: SEVEN },
    made: { left: 9, made: SEVEN, madeBecause: ['held'] },
    notRead: { left: 9, notRead: SEVEN },
  };
  it.each(Object.entries(LEFT))('have words for %s, where nothing was deleted', (_, counts) => {
    expect(saysIt({ ...feed, ...counts }, false)).toBe(true);
  });

  it('say the posts left on other records that people commented on', () => {
    expect(saysIt({ ...about, elsewhere: true, left: 9 }, false)).toBe(false);
    expect(saysIt({ ...about, elsewhere: true, left: 9, commented: SEVEN }, false)).toBe(true);
  });
});
