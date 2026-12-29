import { describe, expect, it } from 'vitest';
import type { MaskedValueInstead } from '@sandforge/shared';

import type { MaskingTally } from './maskingTally.js';
import {
  maskedValuesSentence,
  noteGivenApart,
  noteValues,
  refusedAgainSentence,
  resumeSentence,
  stillHoldSentence,
} from './maskedValueWords.js';

function tally(more: Partial<MaskingTally> = {}): MaskingTally {
  return {
    objectApiName: 'Contact',
    total: 10,
    masked: 10,
    nothingToMask: 0,
    refused: 0,
    unanswered: 0,
    done: true,
    ...more,
  };
}

const value = (more: Partial<MaskedValueInstead>): MaskedValueInstead => ({
  field: 'Passport__c',
  method: 'mask',
  by: 'repeats',
  madeUp: 1,
  emptied: 0,
  kept: 0,
  ...more,
});

const said = (more: Partial<MaskedValueInstead>): string =>
  maskedValuesSentence([
    tally({ values: { fields: [value(more)], keep: more.kept ?? 0, keepIds: [] } }),
  ]);

describe('what a masking says of the values it could not write as its rules do', () => {
  it('names the field, why, how many records, and the method that field takes', () => {
    expect(said({ madeUp: 199 })).toBe(
      ' Contact.Passport__c: Mask writes one value for several records, and the org takes each ' +
        'value once, so 199 record(s) hold a made-up value there. Give the field Nullify, Hash ' +
        'or Fake in a template.',
    );
    expect(said({ by: 'too-long', method: 'hash' })).toContain(
      'Hash writes more characters than the field takes, so 1 record(s) hold a made-up value ' +
        'there. Give the field Nullify, or Constant with a value the org takes in a template.',
    );
    expect(said({ by: 'picklist', madeUp: 0, emptied: 4 })).toContain(
      "what Mask writes is not on the field's list, so 4 record(s) hold nothing there. Give the " +
        'field Nullify, or Constant with a value of its list in a template.',
    );
    expect(said({ by: 'required', method: 'nullify' })).toContain(
      'the org requires a value there, so 1 record(s) hold a made-up value there. Give the field ' +
        'Fake or Hash in a template.',
    );
    expect(said({ by: 'rule', said: 'Nine digits.', kept: 2, madeUp: 0 })).toContain(
      'the org refused what Mask writes: "Nine digits", so 2 record(s) keep what they held ' +
        'there, the rest of them masked. Give the field Constant with a value the org takes in a template.',
    );
    expect(said({ by: 'format', method: 'constant' })).toContain(
      'the org refused what Constant writes, so',
    );
    expect(maskedValuesSentence([tally()])).toBe('');
  });

  it('never names the method the rule has as the one to give the field', () => {
    for (const method of ['hash', 'fake', 'mask'] as const) {
      const advice = said({ method, by: 'duplicate' }).split('Give the field')[1];
      expect(advice.toLowerCase()).not.toContain(` ${method}`);
    }
  });

  it('adds up the batches of an object, and what the run made up before it asked', () => {
    const of = tally();
    noteValues(of, { values: [value({ by: 'rule' })], keepsIds: ['a'] });
    noteValues(of, {
      values: [value({ by: 'rule', madeUp: 0, kept: 1 }), value({ by: 'duplicate' })],
      keepsIds: ['b'],
    });
    noteValues(of, { values: [], keepsIds: [] });
    noteGivenApart(
      [of],
      [
        {
          objectApiName: 'Contact',
          fieldApiName: 'Passport__c',
          method: 'mask',
          why: 'repeats',
          records: 7,
        },
        {
          objectApiName: 'Lead',
          fieldApiName: 'Passport__c',
          method: 'mask',
          why: 'repeats',
          records: 7,
        },
      ],
    );

    expect(of.values).toEqual({
      fields: [
        value({ by: 'rule', madeUp: 1, kept: 1 }),
        value({ by: 'duplicate' }),
        value({ madeUp: 7 }),
      ],
      keep: 2,
      keepIds: ['a', 'b'],
    });
  });

  it('names by their Ids the records that still hold a value, the first of them', () => {
    const ids = Array.from({ length: 7 }, (_, i) => `003${i}`);
    expect(
      stillHoldSentence([
        tally({ refused: 7, refusedIds: ids }),
        tally({
          objectApiName: 'Lead',
          values: { fields: [value({ kept: 1 })], keep: 1, keepIds: ['00Q1'] },
        }),
        tally({ objectApiName: 'Case' }),
      ]),
    ).toBe(' Refused: Contact 0030, 0031, 0032, 0033, 0034…. Still holding a value: Lead 00Q1.');
  });

  it('offers a resume for what it can mask, and says of the rest what would let it', () => {
    const refused = (records: number, toStay: number) =>
      tally({ masked: 10 - records, refused: records, refusedToStay: toStay });

    expect(resumeSentence([refused(3, 0)], true)).toBe(' Resume masks only what this run left.');
    expect(resumeSentence([refused(3, 3)], true)).toBe(
      ' A resume does not help yet: the 3 record(s) it would mask would be refused again for the ' +
        'same reason: change in the org what refuses them, then resume, or mask them with a rule ' +
        'the org takes.',
    );
    expect(resumeSentence([refused(3, 1)], true)).toMatch(
      /^ Resume masks only what this run left; 1 of the 3 record\(s\) would be refused again/,
    );
    // Of a run in slices, whose set says how it goes on.
    expect(refusedAgainSentence([refused(3, 1)])).toBe(
      ' 1 record(s) the org refused would be refused again for the same reason: change in the org ' +
        'what refuses them, then resume, or mask them with a rule the org takes.',
    );
    expect(refusedAgainSentence([refused(3, 0)])).toBe('');
    // Nothing to resume, or nothing left: nothing said.
    expect(resumeSentence([refused(3, 3)], false)).toBe('');
    expect(resumeSentence([tally()], true)).toBe('');
  });
});
