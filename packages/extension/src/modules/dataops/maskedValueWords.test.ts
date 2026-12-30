import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';
import type { MaskedValueAhead, MaskedValueInstead } from '@sandforge/shared';

import type { MaskingTally } from './maskingTally.js';
import {
  maskedValuesSentence,
  methodName,
  noteGivenApart,
  noteValues,
  refusedAgainSentence,
  resumeSentence,
  stillHoldSentence,
  valuesAheadLines,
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
  methods: ['nullify', 'hash', 'fake'],
  ...more,
});

const said = (more: Partial<MaskedValueInstead>): string =>
  maskedValuesSentence([
    tally({ values: { fields: [value(more)], keep: more.kept ?? 0, keepIds: [] } }),
  ]);

describe('the name of a masking method in a sentence', () => {
  it('is the one the page gives it', () => {
    const page = JSON.parse(
      readFileSync(resolve(__dirname, '../../../../webview/src/i18n/locales/en.json'), 'utf8'),
    ) as { dataops: { ruleTypes: Record<string, string> } };
    const methods = Object.keys(page.dataops.ruleTypes) as MaskedValueAhead['method'][];
    expect(methods).toContain('preserve_format');
    expect(Object.fromEntries(methods.map((method) => [method, methodName(method)]))).toEqual(
      page.dataops.ruleTypes,
    );
  });
});

describe('what a masking says of the values it could not write as its rules do', () => {
  it('names the field, why, how many records, and the method that field takes', () => {
    expect(said({ madeUp: 199 })).toBe(
      ' Contact.Passport__c: Mask writes one value for several records, and the org takes each ' +
        'value once, so 199 record(s) hold a made-up value there. Give the field Nullify, Hash ' +
        'or Fake in a template.',
    );
    expect(
      said({ by: 'too-long', method: 'hash', methods: ['nullify', 'fake', 'constant'] }),
    ).toContain(
      'Hash writes more characters than the field takes, so 1 record(s) hold a made-up value ' +
        'there. Give the field Nullify, Fake, or Constant with a value the org takes in a template.',
    );
    expect(
      said({ by: 'picklist', madeUp: 0, emptied: 4, methods: ['nullify', 'constant'] }),
    ).toContain(
      "what Mask writes is not on the field's list, so 4 record(s) hold nothing there. Give the " +
        'field Nullify, or Constant with a value of its list in a template.',
    );
    expect(said({ by: 'required', method: 'nullify', methods: ['fake', 'hash'] })).toContain(
      'the org requires a value there, so 1 record(s) hold a made-up value there. Give the field ' +
        'Fake or Hash in a template.',
    );
    expect(
      said({ by: 'rule', said: 'Nine digits.', kept: 2, madeUp: 0, methods: ['constant'] }),
    ).toContain(
      'the org refused what Mask writes: "Nine digits", so 2 record(s) keep what they held ' +
        'there, the rest of them masked. Give the field Constant with a value the org takes in a template.',
    );
    expect(said({ by: 'format', method: 'constant' })).toContain(
      'the org refused what Constant writes, so',
    );
    expect(maskedValuesSentence([tally()])).toBe('');
  });

  it('names what to change in the org where a record keeps its value and no method would do', () => {
    expect(said({ by: 'rule', said: 'Locked.', kept: 1, madeUp: 0, methods: [] })).toMatch(
      /masked\. No method writes a value the org takes there for 1 record\(s\): change in the org what refuses them, then mask these records again\.$/,
    );
    // The run wrote what the org takes: there is nothing to change.
    expect(said({ by: 'rule', said: 'Nine digits.', methods: [] })).toMatch(
      /1 record\(s\) hold a made-up value there\.$/,
    );
  });

  it('says that no method does of the records tried with every value alone', () => {
    const some = said({
      by: 'rule',
      said: 'Locked.',
      kept: 401,
      untried: 400,
      madeUp: 0,
      methods: [],
    });
    expect(some).toContain('No method writes a value the org takes there for 1 record(s)');
    expect(some).toMatch(
      / 400 record\(s\) that keep theirs were not tried with every value: a run stops trying one that 200 records like them were refused\. Mask these on their own, by their Ids, and the run tries them all\.$/,
    );
    expect(
      said({ by: 'rule', said: 'Locked.', kept: 400, untried: 400, madeUp: 0, methods: [] }),
    ).not.toContain('No method');
  });

  it('says before a run which rule the org does not take on every record, and the method it does', () => {
    const ahead = (more: Partial<MaskedValueAhead>): string[] =>
      valuesAheadLines('Contact', [
        {
          field: 'Passport__c',
          method: 'constant',
          by: 'repeats',
          methods: ['nullify', 'fake'],
          ...more,
        },
      ]);

    expect(ahead({})).toEqual([
      'Contact.Passport__c: Constant writes one value for several records, and the org takes each ' +
        'value once, so a run gives the others a made-up value there. Give the field Nullify or ' +
        'Fake in a template.',
    ]);
    expect(ahead({ method: 'truncate' })[0]).toContain(
      'Truncate can write the same value for several records, and the org takes each value once',
    );
    expect(ahead({ by: 'too-long' })[0]).toContain(
      'Constant writes more characters than the field takes, so a run gives each record a made-up value there.',
    );
    expect(ahead({ by: 'required', method: 'nullify', methods: ['fake'] })[0]).toContain(
      'the org requires a value there, so a run gives each record a made-up value there. Give the field Fake in a template.',
    );
    expect(valuesAheadLines('Contact')).toEqual([]);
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
          methods: ['nullify', 'hash', 'fake'],
        },
        {
          objectApiName: 'Lead',
          fieldApiName: 'Passport__c',
          method: 'mask',
          why: 'repeats',
          records: 7,
          methods: ['nullify', 'hash', 'fake'],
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
    // Those the org refused any change of are named by a sentence of their own.
    const apart = { records: 1, codes: ['INVALID_OPERATION'], ids: ['00T1'] };
    const tasks = { objectApiName: 'Task', refusedForGood: apart };
    expect(stillHoldSentence([tally({ ...tasks, refused: 2, refusedIds: ['00T1', '00T2'] })])).toBe(
      ' Refused: Task 00T2.',
    );
    expect(stillHoldSentence([tally({ ...tasks, refused: 1, refusedIds: ['00T1'] })])).toBe('');
  });

  it('names among the refused none of those someone changed meanwhile, whose sentence names them', () => {
    const changed = { changedMeanwhile: 1, changedMeanwhileIds: ['0031'] };
    expect(
      stillHoldSentence([tally({ ...changed, refused: 2, refusedIds: ['0031', '0032'] })]),
    ).toBe(' Refused: Contact 0032.');
    expect(stillHoldSentence([tally({ ...changed, refused: 1, refusedIds: ['0031'] })])).toBe('');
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
    // Every record masked, and some of their history still to delete.
    expect(resumeSentence([tally()], true, true)).toBe(
      ' Resume deletes what it left of the history and the feed, and masks nothing again.',
    );
    expect(resumeSentence([tally()], false, true)).toBe('');
  });
});
