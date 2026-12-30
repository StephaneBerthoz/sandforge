import type { FrozenPicklistValuesRewritten } from '@sandforge/shared';
import { describe, expect, it } from 'vitest';

import { picklistsRewrittenLines, picklistsRewrittenNotes } from './picklistsRewritten.js';

const REWRITTEN: FrozenPicklistValuesRewritten[] = [
  { objectApiName: 'Account', field: 'Tier__c', scope: 'global', records: 12 },
  {
    objectApiName: 'Case',
    field: 'Kind__c',
    scope: 'record-type',
    records: 3,
    replacedWith: 'Other',
  },
];

const TIER = "Account.Tier__c: 12 record(s), not on the field's list, left out";
const KIND = 'Case.Kind__c: 3 record(s), not taken by the record type, written with "Other"';

const STAGE: FrozenPicklistValuesRewritten = {
  objectApiName: 'Opportunity',
  field: 'StageName',
  scope: 'empty',
  records: 2,
  replacedWith: 'Prospecting',
};
const STAGE_LINE = 'Opportunity.StageName: 2 record(s), left empty, written with "Prospecting"';

describe('picklistsRewrittenLines', () => {
  it('says of each field how many records, what does not take the value and what stands there, and how to keep one', () => {
    expect(picklistsRewrittenLines(REWRITTEN, 'did')).toEqual([
      'picklist values the target does not take, left out or replaced ' +
        "(add one to its field's list there to keep it):",
      `  ${TIER}`,
      `  ${KIND}`,
    ]);
  });

  it('says it of a simulation as what a run would do', () => {
    expect(picklistsRewrittenLines(REWRITTEN, 'would')[0]).toBe(
      'picklist values the target does not take, which would be left out or replaced ' +
        "(add one to its field's list there to keep it):",
    );
  });

  it('says apart the records a required picklist was empty on, and what they are given', () => {
    expect(picklistsRewrittenLines([...REWRITTEN, STAGE], 'did').slice(3)).toEqual([
      'picklists the target requires, given the first value of their list where a record leaves ' +
        'them empty (declare another in requiredFieldDefaults):',
      `  ${STAGE_LINE}`,
    ]);
    expect(picklistsRewrittenLines([STAGE], 'would')).toEqual([
      'picklists the target requires, which would be given the first value of their list where a ' +
        'record leaves them empty (declare another in requiredFieldDefaults):',
      `  ${STAGE_LINE}`,
    ]);
  });

  it('says nothing when the target takes every value', () => {
    expect(picklistsRewrittenLines([], 'did')).toEqual([]);
  });
});

describe('picklistsRewrittenNotes', () => {
  it('reads them in the plan a dry run printed, a note a field', () => {
    expect(picklistsRewrittenNotes({ picklistValuesRewritten: [...REWRITTEN, STAGE] })).toEqual([
      `a picklist value the target does not take — ${TIER}`,
      `a picklist value the target does not take — ${KIND}`,
      `a picklist the target requires — ${STAGE_LINE}`,
    ]);
  });

  it('says nothing of a plan that has none, nor of one an earlier version printed', () => {
    expect(picklistsRewrittenNotes(undefined)).toEqual([]);
    expect(picklistsRewrittenNotes({ perObject: [{ picklistsRewritten: 2 }] })).toEqual([]);
  });
});
