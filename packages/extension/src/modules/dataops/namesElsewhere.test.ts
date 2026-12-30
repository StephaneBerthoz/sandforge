import { describe, expect, it } from 'vitest';

import { namesElsewhereOf, namesElsewhereSaid } from './namesElsewhere.js';

const work = (objectName: string, fields: string[], masked = 1, person: string[] = []) => ({
  objectName,
  objectRules: fields.map((fieldPattern) => ({ fieldPattern })),
  personRules: person.map((fieldPattern) => ({ fieldPattern })),
  tally: { masked },
});

describe('namesElsewhereOf', () => {
  it('names the objects whose names the run masked, a person account’s among them', () => {
    expect(
      namesElsewhereOf([
        work('Contact', ['Contact.Email', 'Contact.LastName']),
        work('Account', ['Account.Phone'], 3, ['Contact.FirstName']),
        work('Visit__c', ['*']),
        work('Case', ['Case.SuppliedName', 'Case.Subject']),
        work('Lead', ['Lead.Name'], 0),
      ]),
    ).toEqual({ namesElsewhere: ['Contact', 'Account', 'Visit__c'] });
  });

  it('says nothing of a run that masked no name', () => {
    expect(namesElsewhereOf([work('Contact', ['Contact.Email'])])).toEqual({});
    expect(namesElsewhereSaid(undefined)).toBe('');
    expect(namesElsewhereSaid([])).toBe('');
  });

  it('says where they are, and that a verification does not read them', () => {
    expect(namesElsewhereSaid(['Contact', 'Lead'])).toMatch(
      /^Not read: records that point at a masked Contact or Lead keep the names from before.*does not read them either/,
    );
  });
});
