import { describe, expect, it } from 'vitest';

import { RULE_NOTE, RULE_NOTE_KEYS, ruleNoteSentences } from './rule-notes.js';

/** The sentences a note is said in, each key without what they all begin with. */
function said(note: string): Array<[string, Record<string, string | number>]> | undefined {
  const held = new RegExp(`^${RULE_NOTE}$`).exec(note)?.groups;
  return (
    held &&
    ruleNoteSentences(held).map(({ key, params }) => [key.replace('common.rowNote.', ''), params])
  );
}

const RULE = 'Validation rule ns__No_Example of the target refused the row without naming a field';
const NONE = 'none of the other forms that reach no one was taken';

describe('ruleNoteSentences', () => {
  it('says which rule it was, and that it reads nothing the run wrote unreachable', () => {
    expect(
      said(
        `${RULE}, and reads none of the addresses and phone numbers the run wrote unreachable in ` +
          'it: there was none to send it again without.',
      ),
    ).toEqual([
      ['refusedByRule', { rules: 'ns__No_Example' }],
      ['ruleReadsNone', {}],
    ]);
  });

  it('names what the rule reads in place of "it", in what came of the forms tried', () => {
    expect(
      said(
        `${RULE}. It reads Email, Phone, which the run wrote unreachable: ${NONE}, nor the row ` +
          'without it.',
      ),
    ).toEqual([
      ['refusedByRule', { rules: 'ns__No_Example' }],
      ['ruleReads', { fields: 'Email, Phone' }],
      ['noFormNorWithout', { fields: 'Email, Phone' }],
    ]);
  });

  it('tells the fields a rule reads through others from those the run wrote', () => {
    expect(
      said(
        'Validation rule A, B of the target refused the row on Level__c. It reads One_f__c, ' +
          'Two_f__c, formula fields the run does not follow; and Hidden__c, which the target does ' +
          'not describe to the user the run writes as, and may be a formula field. The run wrote ' +
          `Email unreachable in it: ${NONE}, and the target requires Email.`,
      ),
    ).toEqual([
      ['refusedByRuleOn', { rules: 'A, B', shownOn: 'Level__c' }],
      ['ruleReadsFormulas', { fields: 'One_f__c, Two_f__c' }],
      ['ruleReadsUndescribed', { fields: 'Hidden__c' }],
      ['wroteUnreachable', { fields: 'Email' }],
      ['noFormRequired', { fields: 'Email' }],
    ]);
  });

  it('counts how often a load had sent the record again', () => {
    expect(
      said(
        `${RULE}. It reads Email, which the run wrote unreachable: already sent again 8 times, ` +
          'the most a load does, it was not sent again.',
      )?.at(-1),
    ).toEqual(['sentSoOften', { max: 8 }]);
    expect(
      said(
        `${RULE}. It reads Email, which the run wrote unreachable: already sent again 3 times ` +
          'without the fields the validation rules of the target refused, the most a load does, ' +
          'it was not sent again.',
      )?.at(-1),
    ).toEqual(['sentForRules', { max: 3 }]);
  });

  it('knows no other text, and says each sentence by a key it lists', () => {
    expect(said('A validation rule refused the row.')).toBeUndefined();
    expect(said(`${RULE}. It reads Email.`)).toBeUndefined();
    expect(RULE_NOTE_KEYS).toContain('common.rowNote.noFormOnAGuess');
    expect(new Set(RULE_NOTE_KEYS).size).toBe(RULE_NOTE_KEYS.length);
  });
});
