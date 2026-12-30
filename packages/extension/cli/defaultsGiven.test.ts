import { describe, expect, it } from 'vitest';

import { defaultsGivenLines, defaultsGivenNotes, type DefaultGiven } from './defaultsGiven.js';

const STAGE: DefaultGiven = {
  objectApiName: 'Opportunity',
  field: 'StageName',
  affectedRecords: 2,
};

describe('defaultsGivenLines', () => {
  it('says of each default how many records it fills, and nothing of one that fills none', () => {
    expect(
      defaultsGivenLines([
        STAGE,
        { objectApiName: 'Account', field: 'Name', affectedRecords: 0 },
        { objectApiName: 'Contact', field: 'LastName', affectedRecords: 1 },
      ]),
    ).toEqual([
      'default for Opportunity.StageName: 2 record(s)',
      'default for Contact.LastName: 1 record(s)',
    ]);
  });

  it('says how each record gets a value of its own, with the first one where it was made', () => {
    const [byName, byToken] = defaultsGivenLines([
      { ...STAGE, field: 'Name', perRecord: 'name', example: 'Deal 1' },
      { ...STAGE, field: 'Code__c', perRecord: 'token' },
    ]);

    expect(byName).toContain('its rank appended: the field is the record name (first: "Deal 1")');
    expect(byToken).toMatch(/from the token the value carries$/);
  });
});

describe('defaultsGivenNotes', () => {
  it('reads them in the plan a dry run printed, and says nothing of a plan without any', () => {
    expect(defaultsGivenNotes({ requiredDefaults: [STAGE] })).toEqual([
      'declared in requiredFieldDefaults — default for Opportunity.StageName: 2 record(s)',
    ]);
    expect(defaultsGivenNotes({ requiredDefaults: [] })).toEqual([]);
    expect(defaultsGivenNotes(undefined)).toEqual([]);
  });
});
