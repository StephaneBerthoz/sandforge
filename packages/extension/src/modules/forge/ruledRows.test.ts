import { describe, it, expect } from 'vitest';
import type { ForgeGap } from '@sandforge/shared';
import {
  notSentAloneNote,
  objectsARuleMayBlock,
  refusedWithoutARecord,
  requestsForRuledRows,
  ROWS_SENT_ALONE,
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
      ', up to 12 of them to send again, each on its own, the records a duplicate rule refuses',
    );
    expect(ruledRowsWords({})).toBe('');
    expect(ruledRowsWords(undefined)).toBe('');
  });
});

describe('notSentAloneNote', () => {
  it('says why, and the way to have the record written', () => {
    expect(notSentAloneNote('rows')).toContain(`${ROWS_SENT_ALONE} records of an object`);
    expect(notSentAloneNote('requests')).toContain('the requests the target has left today');
    for (const why of ['rows', 'requests'] as const) {
      expect(notSentAloneNote(why)).toContain("turn the target's duplicate rule off");
    }
  });
});
