import { describe, expect, it } from 'vitest';

import type { FieldInfo } from './ForgeExecutor.js';
import { AnonymizedAsWritten, shortTextsSummaryLines } from './anonymizedAsWritten.js';

/** A describe of the target that shows `names`, texts each. */
function described(...names: string[]): FieldInfo[] {
  return names.map((name) => ({
    name,
    type: 'string',
    queryable: true,
    createable: true,
    updateable: true,
    isReference: false,
  }));
}

describe('AnonymizedAsWritten', () => {
  it('keeps per object the fields anonymized and, apart, the short texts read, each under its source name', () => {
    const kept = new AnonymizedAsWritten();
    // The rows hold the short texts under the names the run writes them by.
    kept.note('Contact', ['LastName'], [{ name: 'Ref__c' }, { name: 'Title' }], {
      Reference__c: 'Ref__c',
    });
    kept.note('Contact', ['FirstName', 'LastName'], [{ name: 'Title' }], {});

    expect(kept.report()).toEqual({
      anonymizedAsWritten: [{ objectApiName: 'Contact', fields: ['FirstName', 'LastName'] }],
      shortTexts: [{ objectApiName: 'Contact', fields: ['Reference__c', 'Title'] }],
    });
  });

  it('keeps no empty entry for an object of which it read short texts alone', () => {
    const kept = new AnonymizedAsWritten();
    kept.note('Case', [], [{ name: 'Subject' }], {});
    kept.note('Account', ['Name'], [], {});

    expect(kept.report()).toEqual({
      anonymizedAsWritten: [{ objectApiName: 'Account', fields: ['Name'] }],
      shortTexts: [{ objectApiName: 'Case', fields: ['Subject'] }],
    });
  });

  it('says no short text where it read none, and every anonymized field as before', () => {
    const kept = new AnonymizedAsWritten();
    expect(kept.report()).toEqual({ anonymizedAsWritten: [] });
    kept.note('Contact', ['Email'], [], {});
    expect(kept.report()).toEqual({
      anonymizedAsWritten: [{ objectApiName: 'Contact', fields: ['Email'] }],
    });
  });

  it('names apart the fields no row carried because the target does not show them, and no short text of them', () => {
    const kept = new AnonymizedAsWritten();
    kept.note(
      'Account',
      ['Name', 'PersonBirthdate', 'PersonEmail'],
      [{ name: 'Site' }, { name: 'PersonDepartment' }],
      { PersonEmail: 'Email__c' },
      [{ Name: 'x' }],
      { targetFields: described('Name', 'Site', 'Email__c') },
    );

    expect(kept.report()).toEqual({
      // `PersonEmail` goes under the name `--map` gives it, which the target shows.
      anonymizedAsWritten: [
        {
          objectApiName: 'Account',
          fields: ['Name', 'PersonEmail'],
          notInTarget: ['PersonBirthdate'],
        },
      ],
      shortTexts: [{ objectApiName: 'Account', fields: ['Site'] }],
    });
    expect([...kept.fieldsOf('Account')].sort()).toEqual(['Name', 'PersonEmail']);
  });

  it('names as anonymized every field asked when the target was not described, or a row carries it', () => {
    const kept = new AnonymizedAsWritten();
    kept.note('Account', ['Name', 'PersonBirthdate'], [], {}, [{ Name: 'x' }]);
    kept.note('Contact', ['Birthdate'], [], {}, [{ Birthdate: 'x' }], { shown: [] });

    expect(kept.report().anonymizedAsWritten).toEqual([
      { objectApiName: 'Account', fields: ['Name', 'PersonBirthdate'] },
      { objectApiName: 'Contact', fields: ['Birthdate'] },
    ]);
  });

  it('names an object of which the target shows no anonymized field, with none anonymized', () => {
    const kept = new AnonymizedAsWritten();
    kept.note('Invoice__c', ['Payer_SSN__c'], [], {}, [{}], { shown: described('Name') });

    expect(kept.report().anonymizedAsWritten).toEqual([
      { objectApiName: 'Invoice__c', fields: [], notInTarget: ['Payer_SSN__c'] },
    ]);
  });
});

describe('AnonymizedAsWritten.fieldsOf', () => {
  it('reads the fields anonymized on an object, by their source names, and none of the short texts', () => {
    const kept = new AnonymizedAsWritten();
    kept.note('Contact', ['LastName'], [{ name: 'Title' }], { LastName: 'Surname__c' });
    kept.note('Contact', ['Customer_SSN__c'], [], {});

    expect([...kept.fieldsOf('Contact')].sort()).toEqual(['Customer_SSN__c', 'LastName']);
    expect(kept.fieldsOf('Account').size).toBe(0);
  });
});

describe('shortTextsSummaryLines', () => {
  it('counts the short texts a run read by object, says what it took out of them, and where each is named', () => {
    const lines = shortTextsSummaryLines(
      [
        { objectApiName: 'Case', fields: ['Subject'] },
        { objectApiName: 'Contact', fields: ['Reference__c', 'Title'] },
      ],
      false,
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^short texts read: 3 of 2 object\(s\): Contact 2, Case 1 /);
    expect(lines[0]).toContain('an IBAN, a card or a social security number whose check holds');
    expect(lines[0]).toContain('any other code or number');
    expect(lines[0]).toContain(
      "the record's name, email or phone replaced where they stand, a first or a middle name " +
        'beside another of its names, alone in the field, or with a capital where it is no common ' +
        'word;',
    );
    expect(lines[0]).toContain('--json names each under shortTexts');
  });

  it('says what a dry run would read, and nothing where none was read', () => {
    expect(
      shortTextsSummaryLines([{ objectApiName: 'Case', fields: ['Subject'] }], true)[0],
    ).toMatch(/^short texts it would read: 1 of 1 object\(s\): Case 1 /);
    expect(shortTextsSummaryLines(undefined, false)).toEqual([]);
    expect(shortTextsSummaryLines([], true)).toEqual([]);
  });
});
