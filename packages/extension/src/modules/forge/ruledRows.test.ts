import { describe, it, expect } from 'vitest';
import type { ForgeGap } from '@sandforge/shared';
import { SplitAllowance } from '../../core/common/governorLimit.js';
import {
  allowanceAnswerOf,
  notSentAloneNote,
  objectsARuleMayBlock,
  refusedWithoutARecord,
  requestsForRuledRows,
  ROWS_SENT_ALONE,
  RuledRowsSent,
  ruledRowsWords,
} from './ruledRows.js';

/** What a duplicate rule of the target does on insert, as Review reads it. */
function ruleOn(objectApiName: string, action: 'allow' | 'block' | 'unknown'): ForgeGap {
  return {
    id: `${objectApiName}-${action}`,
    kind: 'duplicate_rule',
    severity: action === 'allow' ? 'info' : 'warning',
    source: 'metadata',
    objectApiName,
    rows: 0,
    detail: { rule: 'A rule', action },
    decisions: ['ignore'],
  };
}

describe('refusedWithoutARecord', () => {
  const RULED = 'DUPLICATES_DETECTED: Use one of these records?';

  it('is a refusal by a duplicate rule alone that names no record', () => {
    expect(refusedWithoutARecord({ id: '', success: false, errors: [RULED] })).toBe(true);
  });

  it('is none of a row written, refused for something else too, or whose record is named', () => {
    expect(refusedWithoutARecord({ id: '001', success: true, errors: [] })).toBe(false);
    expect(refusedWithoutARecord({ id: '', success: false, errors: [] })).toBe(false);
    expect(
      refusedWithoutARecord({
        id: '',
        success: false,
        errors: [RULED, 'REQUIRED_FIELD_MISSING: Missing [LastName]'],
      }),
    ).toBe(false);
    expect(
      refusedWithoutARecord({
        id: '',
        success: false,
        errors: [RULED],
        duplicateMatchIds: ['003Fk00000AbCdEIAV'],
      }),
    ).toBe(false);
  });
});

describe('the requests of the rows sent again on their own', () => {
  it('counts the objects a rule blocks an insert of, or may, and none a rule only alerts on', () => {
    expect(
      objectsARuleMayBlock([
        ruleOn('Account', 'allow'),
        ruleOn('Contact', 'block'),
        ruleOn('Lead', 'unknown'),
        { ...ruleOn('Case', 'block'), kind: 'validation_rule' },
      ]),
    ).toEqual(new Set(['Contact', 'Lead']));
  });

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

describe('allowanceAnswerOf', () => {
  it('hands the run the requests counted for those rows apart from its smaller calls', () => {
    const parts = { run: 100, duplicates: 200 };

    expect(allowanceAnswerOf({ estimate: 300, remaining: 700, parts })).toEqual({
      splitAllowance: 200,
      ruledRows: 200,
    });
    // Counted against a target that would not say what it has left, too.
    expect(allowanceAnswerOf({ estimate: 300, parts })).toEqual({ ruledRows: 200 });
    // Left out of the estimate, or none to count: its smaller calls alone.
    const without = { estimate: 100, remaining: 200, parts: { run: 100, duplicates: 0 } };
    expect(allowanceAnswerOf(without)).toEqual({ splitAllowance: 50 });
    expect(allowanceAnswerOf({ estimate: 1, remaining: 3 })).toEqual({ splitAllowance: 1 });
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
    for (const why of ['rows', { allowed: 0 }, { allowed: 2000 }] as const) {
      expect(notSentAloneNote(why)).toContain("turn the target's duplicate rule off");
    }
  });
});
