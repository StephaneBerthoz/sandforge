import type { FrozenPicklistValuesRewritten } from '@sandforge/shared';
import { describe, expect, it } from 'vitest';

import {
  CHOOSE_VALUE,
  picklistsRewrittenLines,
  picklistsRewrittenNotes,
} from './picklistsRewritten.js';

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
    // On the list already, a value its record type does not offer is not kept
    // by adding it there.
    expect(picklistsRewrittenLines(REWRITTEN, 'did')).toEqual([
      "picklist values the target's lists do not hold, left out or replaced " +
        "(to keep one, add it to its field's list there):",
      `  ${TIER}`,
      'picklist values the record type does not take, left out or replaced ' +
        "(to keep one, select it among that record type's picklist values in the target):",
      `  ${KIND}`,
    ]);
  });

  it('says it of a simulation as what a run would do', () => {
    expect(
      picklistsRewrittenLines(REWRITTEN, 'would').filter((line) => !line.startsWith('  ')),
    ).toEqual([
      "picklist values the target's lists do not hold, which would be left out or replaced " +
        "(to keep one, add it to its field's list there):",
      'picklist values the record type does not take, which would be left out or replaced ' +
        "(to keep one, select it among that record type's picklist values in the target):",
    ]);
  });

  it('says apart the records a required picklist was empty on, and what they are given', () => {
    expect(picklistsRewrittenLines([...REWRITTEN, STAGE], 'did').slice(4)).toEqual([
      'picklists the target requires, given the first value of their list where a record leaves ' +
        'them empty (to choose another, declare it in requiredFieldDefaults):',
      `  ${STAGE_LINE}`,
    ]);
    expect(picklistsRewrittenLines([STAGE], 'would')).toEqual([
      'picklists the target requires, which would be given the first value of their list where a ' +
        'record leaves them empty (to choose another, declare it in requiredFieldDefaults):',
      `  ${STAGE_LINE}`,
    ]);
    // A replay reads its configuration from a file named on its command.
    expect(picklistsRewrittenLines([STAGE], 'did', CHOOSE_VALUE.replay)[0]).toBe(
      'picklists the target requires, given the first value of their list where a record leaves ' +
        'them empty (to choose another, declare it in requiredFieldDefaults of the file ' +
        '--replay-config names):',
    );
  });

  it('says nothing when the target takes every value', () => {
    expect(picklistsRewrittenLines([], 'did')).toEqual([]);
  });
});

describe('picklistsRewrittenNotes', () => {
  it('reads them in the plan a dry run printed, a note a field', () => {
    expect(picklistsRewrittenNotes({ picklistValuesRewritten: [...REWRITTEN, STAGE] })).toEqual([
      `a picklist value the target does not take — ${TIER} (to keep it, add it to its field's list there)`,
      `a picklist value the target does not take — ${KIND} (to keep it, select it among that record type's picklist values in the target)`,
      `a picklist the target requires — ${STAGE_LINE} (to choose it, declare it in requiredFieldDefaults)`,
    ]);
  });

  it('says nothing of a plan that has none, nor of one an earlier version printed', () => {
    expect(picklistsRewrittenNotes(undefined)).toEqual([]);
    expect(picklistsRewrittenNotes({ perObject: [{ picklistsRewritten: 2 }] })).toEqual([]);
  });
});
