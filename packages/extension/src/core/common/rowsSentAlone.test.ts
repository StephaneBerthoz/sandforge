import { describe, it, expect } from 'vitest';
import { SplitAllowance } from './governorLimit.js';
import {
  notSentAloneNote,
  refusedWithoutARecord,
  requestsForRuledRows,
  ROWS_SENT_ALONE,
  RuledRowsSent,
  ruledRowsWords,
  sentAloneInVainNote,
} from './rowsSentAlone.js';

describe('refusedWithoutARecord', () => {
  const RULED = 'DUPLICATES_DETECTED: Use one of these records?';

  it('is a refusal by a duplicate rule alone that names no record', () => {
    expect(refusedWithoutARecord({ success: false, errors: [RULED] })).toBe(true);
  });

  it('is none of a row written, refused for something else too, or whose record is named', () => {
    expect(refusedWithoutARecord({ success: true, errors: [] })).toBe(false);
    expect(refusedWithoutARecord({ success: false, errors: [] })).toBe(false);
    expect(
      refusedWithoutARecord({
        success: false,
        errors: [RULED, 'REQUIRED_FIELD_MISSING: Missing [LastName]'],
      }),
    ).toBe(false);
    expect(
      refusedWithoutARecord({
        success: false,
        errors: [RULED],
        duplicateMatchIds: ['003Fk00000AbCdEIAV'],
      }),
    ).toBe(false);
  });
});

describe('the requests of the rows sent again on their own', () => {
  it('is one a row, up to the rows an object may send', () => {
    const writes = [
      { objectApiName: 'Account', rows: 5 },
      { objectApiName: 'Contact', rows: 12 },
      { objectApiName: 'Lead', rows: ROWS_SENT_ALONE + 1 },
    ];

    expect(requestsForRuledRows(writes, new Set(['Contact', 'Lead']))).toBe(12 + ROWS_SENT_ALONE);
    expect(requestsForRuledRows(writes, new Set())).toBe(0);
    expect(requestsForRuledRows(writes, undefined)).toBe(0);
  });

  it('is said on the line of the requests when it is counted', () => {
    expect(ruledRowsWords({ duplicates: 12 })).toBe(
      ', counting up to 12 to send again, each on its own, the records a duplicate rule refuses',
    );
    expect(ruledRowsWords({})).toBe('');
    expect(ruledRowsWords(undefined)).toBe('');
  });
});

describe('RuledRowsSent', () => {
  const contact = { objectApiName: 'Contact', op: 'insert' } as const;
  /** How many of `rows` rows were taken, and what the last answer was. */
  const taken = (sent: RuledRowsSent, rows: number) => {
    const answers = Array.from({ length: rows }, () => sent.take(contact));
    return { sent: answers.filter((answer) => answer === true).length, last: answers.at(-1) };
  };

  it('takes the requests kept for the rows first, then the smaller calls of the run', () => {
    const allowance = new SplitAllowance(2);
    const sent = new RuledRowsSent(allowance);
    sent.keep(3);

    expect(taken(sent, 3)).toEqual({ sent: 3, last: true });
    expect(allowance.spent).toBe(0);
    expect(taken(sent, 3)).toEqual({ sent: 2, last: { allowed: 2 } });
  });

  it('stops at the rows an object may send, whatever is kept, each object on its own', () => {
    const sent = new RuledRowsSent(new SplitAllowance());
    sent.keep(1000);

    expect(taken(sent, ROWS_SENT_ALONE + 1)).toEqual({ sent: ROWS_SENT_ALONE, last: 'rows' });
    expect(sent.take({ objectApiName: 'Lead', op: 'insert' })).toBe(true);
  });

  it('says which bound stopped it: the share of an object, the run, or what the target has left', () => {
    const byObject = new RuledRowsSent(new SplitAllowance(2000, 1));
    const byRun = new RuledRowsSent(new SplitAllowance(2, 500));
    const byTarget = new RuledRowsSent(new SplitAllowance(0));

    expect(taken(byObject, 2).last).toEqual({ allowed: 1 });
    expect(taken(byRun, 3).last).toEqual({ allowed: 2 });
    expect(taken(byTarget, 1).last).toEqual({ allowed: 0 });
  });
});

describe('notSentAloneNote', () => {
  it('says why, and the way to have the record written', () => {
    expect(notSentAloneNote('rows')).toContain(`${ROWS_SENT_ALONE} records of an object`);
    expect(notSentAloneNote({ allowed: 2000 })).toContain(
      ': the run had spent the 2000 smaller calls it allows itself. ',
    );
    expect(notSentAloneNote({ allowed: 0 })).toContain(
      ': what the org has left today allowed the run none. ',
    );
    expect(notSentAloneNote({ failed: 'INVALID_SESSION_ID: Session expired' })).toContain(
      ": the call before it failed for a reason that is no record's " +
        '(INVALID_SESSION_ID: Session expired). ',
    );
    for (const why of ['rows', { allowed: 0 }, { allowed: 2000 }, { failed: 'X' }] as const) {
      expect(notSentAloneNote(why)).toContain("turn the target's duplicate rule off");
    }
  });
});

describe('sentAloneInVainNote', () => {
  it('says what the call failed with, and the way to have the record written', () => {
    const note = sentAloneInVainNote('UNABLE_TO_LOCK_ROW: unable to obtain exclusive access');

    expect(note).toContain('(UNABLE_TO_LOCK_ROW: unable to obtain exclusive access). ');
    expect(note).toContain("turn the target's duplicate rule off");
  });
});
