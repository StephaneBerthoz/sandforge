import { describe, expect, it } from 'vitest';
import {
  cancelledBeforeItNamed,
  mayHaveBeenWrittenPart,
  recordsWritten,
  wroteOrMayHave,
} from './loadWrote.js';

/** What a load that wrote nothing says of it. */
const NOTHING = {
  perObject: [],
  placeholders: [],
  purge: { deleted: {}, deactivated: {}, failures: [] },
};
const ACCOUNTS = { objectApiName: 'Account', rows: 2 };

describe('what a Frozen load wrote, or may have', () => {
  it.each([
    ['a record inserted', { perObject: [{ inserted: 1 }] }],
    ['a placeholder', { placeholders: [{}] }],
    ['a record purged', { purge: { deleted: { Account: 1 }, deactivated: {}, failures: [] } }],
    ['a record deactivated', { purge: { deleted: {}, deactivated: { Contact: 1 }, failures: [] } }],
  ])('counts %s', (_what, over) => {
    const written = { ...NOTHING, ...over } as unknown as typeof NOTHING;
    expect(recordsWritten(written)).toBe(1);
    expect(wroteOrMayHave(written)).toBe(true);
  });

  it('takes a load that wrote none for one that may have, once a call got no answer', () => {
    expect(wroteOrMayHave(NOTHING)).toBe(false);
    expect(wroteOrMayHave({ ...NOTHING, mayHaveBeenWritten: [] })).toBe(false);
    expect(wroteOrMayHave({ ...NOTHING, mayHaveBeenWritten: [ACCOUNTS] })).toBe(true);
  });

  it('reads the calls no answer came for from the journal, by object and rows alone', () => {
    const at = '2026-12-27T10:00:00.000Z';
    const calls = [
      { ...ACCOUNTS, at, broke: true as const },
      { objectApiName: 'Contact', rows: 300, at, job: '750000000000001AAA' },
    ];
    expect(mayHaveBeenWrittenPart({ unanswered: () => calls })).toEqual({
      mayHaveBeenWritten: [ACCOUNTS, { objectApiName: 'Contact', rows: 300 }],
    });
    expect(mayHaveBeenWrittenPart({ unanswered: () => [] })).toEqual({});
    expect(mayHaveBeenWrittenPart(undefined)).toEqual({});
  });

  it('says of a cancelled load that it wrote nothing only when each call was answered', () => {
    expect(cancelledBeforeItNamed()).toBe(
      ' before it created or deleted a record: the mapping is left as it was.',
    );
    expect(cancelledBeforeItNamed([ACCOUNTS])).toBe(
      ': a call of 2 Account row(s) had no answer, and the target may hold them. No other record ' +
        'was created or deleted, and the mapping is left as it was. The next load is refused ' +
        'until that call is settled, and says how.',
    );
    expect(cancelledBeforeItNamed([ACCOUNTS, { objectApiName: 'Contact', rows: 1 }])).toBe(
      ': 2 calls of 2 Account row(s), 1 Contact row(s) had no answer, and the target may hold ' +
        'them. No other record was created or deleted, and the mapping is left as it was. The ' +
        'next load is refused until those calls are settled, and says how.',
    );
  });
});
