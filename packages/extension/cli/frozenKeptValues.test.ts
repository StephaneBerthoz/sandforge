import { describe, expect, it } from 'vitest';

import {
  clearedWithoutARuleLines,
  textsCutInADatasetLines,
  contactPointsKeptLines,
  contactPointsUnreadLines,
  valuesNotKeptLines,
} from './frozenKeptValues.js';

describe('contactPointsKeptLines', () => {
  it('names each field with what it holds and how many, and the way out', () => {
    expect(
      contactPointsKeptLines([
        { field: 'EmailMessage.ValidatedFromAddress', kind: 'email', values: 12 },
        { field: 'Case.Origin', kind: 'phone', values: 1 },
      ]),
    ).toEqual([
      '! the dataset holds, as its source does: 12 email address(es) in ' +
        'EmailMessage.ValidatedFromAddress, 1 phone number(s) in Case.Origin. The version that ' +
        'froze it kept what this one does not. Extract it again, and replace the copies already ' +
        'shared.',
    ]);
  });

  it('says nothing of a dataset that holds none', () => {
    expect(contactPointsKeptLines([])).toEqual([]);
    expect(contactPointsKeptLines(undefined)).toEqual([]);
  });
});

describe('contactPointsUnreadLines', () => {
  it('names the objects whose files could not be read, what they may hold, and the way out', () => {
    expect(contactPointsUnreadLines(['Case', 'EmailMessage'])).toEqual([
      "! the dataset's files of Case, EmailMessage could not be read. The version that froze it " +
        'may have kept real email addresses or phone numbers there. Give your user the right to ' +
        "read them, in the dataset's data folder, or extract it again, before you share it.",
    ]);
  });

  it('says nothing when each was read', () => {
    expect(contactPointsUnreadLines(undefined)).toEqual([]);
    expect(contactPointsUnreadLines([])).toEqual([]);
  });
});

describe('valuesNotKeptLines', () => {
  it('names each field with how many values, and the rule that keeps them', () => {
    const [line, ...others] = valuesNotKeptLines([
      { field: 'Account.Level__c', values: 4 },
      { field: 'Opportunity.StageName', values: 1 },
    ]);

    expect(others).toEqual([]);
    expect(line).toContain('Account.Level__c (4), Opportunity.StageName (1)');
    expect(line).toContain('{"generator": "keep", "approved": true}');
  });

  it('says nothing when no value was emptied', () => {
    expect(valuesNotKeptLines([])).toEqual([]);
    expect(valuesNotKeptLines(undefined)).toEqual([]);
  });
});

describe('clearedWithoutARuleLines', () => {
  it('names each field with how many values, the ones that matter first, and the way to have one', () => {
    const [line, ...others] = clearedWithoutARuleLines([
      { field: 'Case.Reason', values: 3 },
      { field: 'EmailMessage.ValidatedFromAddress', values: 5 },
    ]);

    expect(others).toEqual([]);
    expect(line).toContain('EmailMessage.ValidatedFromAddress (5), Case.Reason (3)');
    expect(line).toContain('give it a rule that pseudonymizes it');
  });

  it('counts the others past twelve, the manifest naming them all', () => {
    const [line] = clearedWithoutARuleLines(
      Array.from({ length: 30 }, (_, at) => ({ field: `Case.F${at}__c`, values: 1 })),
    );
    expect(line).toContain(
      'Case.F11__c (1) and 18 more field(s), which the manifest names ' +
        '(coverage.clearedWithoutARule)',
    );
    expect(line).not.toContain('Case.F12__c');
  });

  it('says nothing when the rules file has one for every field emptied', () => {
    expect(clearedWithoutARuleLines([])).toEqual([]);
    expect(clearedWithoutARuleLines(undefined)).toEqual([]);
  });
});

describe('textsCutInADatasetLines', () => {
  it('names each field with how many texts lost their end, and why', () => {
    expect(
      textsCutInADatasetLines([
        { field: 'Case.Subject', values: 3 },
        { field: 'Lead.Company', values: 1 },
      ]),
    ).toEqual([
      'text cut to the length of its field, its end left out: Case.Subject (3), Lead.Company (1): ' +
        'a made-up address or number can be longer than the one it replaces, and a load refuses a ' +
        'text longer than its field. The manifest counts them (coverage.textsCut)',
    ]);
  });

  it('says nothing when none was cut', () => {
    expect(textsCutInADatasetLines([])).toEqual([]);
    expect(textsCutInADatasetLines(undefined)).toEqual([]);
  });
});
