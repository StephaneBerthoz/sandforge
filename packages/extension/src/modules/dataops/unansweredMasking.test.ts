import type { DataOpsAnonymizeResponse } from '@sandforge/shared';
import { describe, expect, it, vi } from 'vitest';

import {
  endingUnanswered,
  unansweredAside,
  unansweredOf,
  unansweredSentence,
} from './unansweredMasking.js';

const NOW = Date.parse('2026-12-01T10:04:00.000Z');
const contact = (n: number): string => `003${String(n).padStart(12, '0')}`;
const callOf = (at: string, ns: number[], objectApiName = 'Contact') => ({
  objectApiName,
  at,
  ids: ns.map(contact),
});

describe('the records of a call a masking stopped during', () => {
  it('are each counted once, until the last of its calls is over', () => {
    expect(
      unansweredOf(
        [
          callOf('2026-12-01T10:00:00.000Z', [1, 2]),
          // The same record, by its Id of eighteen characters.
          { ...callOf('2026-12-01T10:01:30.500Z', [3]), ids: [`${contact(2)}AAA`, contact(3)] },
        ],
        NOW,
      ),
    ).toEqual({ records: 3, until: '2026-12-01T10:11:31Z' });
  });

  it('are those the org may have masked once ten minutes went by, and none without a call', () => {
    expect(unansweredOf([callOf('2026-12-01T09:54:00.000Z', [1])], NOW)).toEqual({ records: 1 });
    expect(unansweredOf([callOf('2026-12-01T10:00:00.000Z', [])], NOW)).toBeUndefined();
    expect(unansweredOf([], NOW)).toBeUndefined();
  });

  it('are said with until when the org may mask them, and how their values come back', () => {
    const until = '2026-12-01T10:10:00Z';
    expect(unansweredSentence({ records: 200, until, inBackup: true })).toBe(
      ` But the call it stopped during got no answer: until ${until}, the org may still mask the ` +
        '200 record(s) it was sent. A restore of its backup, asked from then on, puts their ' +
        'values back.',
    );
    expect(unansweredSentence({ records: 200, inBackup: true })).toBe(
      ' But the call it stopped during got no answer: the org may have masked the 200 record(s) ' +
        'it was sent. A restore of its backup puts their values back.',
    );
    expect(unansweredSentence({ records: 200, until })).toMatch(
      / it was sent\. No backup kept here holds the values they had\.$/,
    );
    expect(unansweredSentence(undefined)).toBe('');
    expect(unansweredAside(undefined)).toBe('');
  });

  it('are said by the result of a run given up, the rest of what it answers as it was', () => {
    const replies = {
      origin: 'req-1',
      ended: vi.fn<(result: DataOpsAnonymizeResponse['payload']) => void>(),
    };
    const result: DataOpsAnonymizeResponse['payload'] = {
      templateId: 't',
      status: 'success',
      recordsProcessed: 0,
      recordsFailed: 0,
      recordsNotMasked: 0,
      objects: [],
      message: 'Given up.',
      errors: [],
    };
    const unanswered = { records: 200, inBackup: true as const };

    const said = endingUnanswered(replies, unanswered);
    said.ended(result);

    expect(said.origin).toBe('req-1');
    expect(replies.ended).toHaveBeenCalledWith({
      ...result,
      message: `Given up.${unansweredSentence(unanswered)}`,
      unanswered,
    });
    // Without such a call, they are the replies given.
    expect(endingUnanswered(replies, undefined)).toBe(replies);
  });
});
