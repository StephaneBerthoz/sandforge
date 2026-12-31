import { describe, expect, it } from 'vitest';
import { removalReasonKeys, removalReasonWords } from './removal-reasons.js';

describe('removalReasonWords', () => {
  it('gives the words of a reason SandForge wrote, and what they hold', () => {
    expect(removalReasonWords('The org gave no reason.')).toEqual({
      key: 'removalReasons.noReason',
      params: {},
    });
    expect(
      removalReasonWords(
        'The user SandForge connects as may not delete Contact records in this org: the 1200 ' +
          'record(s) of the run stay, and were not sent.',
      ),
    ).toEqual({ key: 'removalReasons.undeletable', params: { object: 'Contact', count: 1200 } });
    expect(
      removalReasonWords(
        'Contact.Email, Contact.Phone: the value from before is no longer taken ' +
          '(INVALID_EMAIL_ADDRESS: a rule\nof two lines) — left as the run wrote it',
      ),
    ).toEqual({
      key: 'removalReasons.valueNotTaken',
      params: {
        fields: 'Contact.Email, Contact.Phone',
        why: 'INVALID_EMAIL_ADDRESS: a rule\nof two lines',
      },
    });
  });

  it('gives a number as one, and none for what a note of several counts leaves out', () => {
    expect(
      removalReasonWords(
        'The org could not lock 1200 record(s) (UNABLE_TO_LOCK_ROW), each sent again up to 3 ' +
          'times, a wait before each: 1199 deleted, 1 still refused.',
      ),
    ).toEqual({
      key: 'removalReasons.lockResent',
      params: { count: 1200, max: 3, deleted: 1199, gone: 0, refused: 1 },
    });
    expect(
      removalReasonWords(
        'Refused at first, sent again once the rest had gone: 3 kept for records that stay, 2 refused again.',
      ),
    ).toEqual({
      key: 'removalReasons.secondTry',
      params: { deleted: 0, gone: 0, held: 3, unread: 0, changed: 0, refused: 2 },
    });
  });

  it('tells apart two sentences that begin alike', () => {
    const last = 'and never brings one back from the recycle bin.';
    expect(
      removalReasonWords(
        '2 relation(s) of its contacts to other accounts were deleted first: Salesforce refuses ' +
          `an account while one is there, ${last}`,
      )?.key,
    ).toBe('removalReasons.relationsDeleted');
    const job =
      'Bulk API job 750000000000001AAA, which deletes them, could not be read back (reset)';
    const again = ', and may still be running: ask again once the org answers for it';
    expect(removalReasonWords(`${job}${again}`)?.key).toBe('removalReasons.call.jobUnread');
    expect(
      removalReasonWords(
        `${job}${again}, or from 2026-12-08T08:10:00.000Z, when no job of that day is left`,
      ),
    ).toEqual({
      key: 'removalReasons.call.jobUnreadUntil',
      params: { job: '750000000000001AAA', why: 'reset', until: '2026-12-08T08:10:00.000Z' },
    });
  });

  it("does not know the org's own words, nor a sentence it only begins", () => {
    for (const said of [
      'DELETE_FAILED: a Case still names it in AccountId',
      'The org gave no reason. Try again.',
      '',
    ]) {
      expect(removalReasonWords(said)).toBeUndefined();
    }
  });

  it('names each key once', () => {
    const keys = removalReasonKeys();
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.every((key) => /^removalReasons(?:\.\w+){1,3}$/.test(key))).toBe(true);
  });
});
