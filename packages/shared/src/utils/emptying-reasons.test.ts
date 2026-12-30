import { describe, expect, it } from 'vitest';
import { emptyingReasonKeys, emptyingReasonWords } from './emptying-reasons.js';

describe('emptyingReasonWords', () => {
  it('gives the words of a reason an emptying alone gives, and what they hold', () => {
    expect(
      emptyingReasonWords('Not deleted for good: the job was not handed over — reset'),
    ).toEqual({ key: 'dataopsEmpty.said.jobNotHandedOver', params: { why: 'reset' } });
    expect(
      emptyingReasonWords(
        '1200 relation(s) of contacts to other accounts were deleted first: Salesforce refuses ' +
          'an account while one of its contacts is related to another. Undo does not bring them back.',
      ),
    ).toEqual({ key: 'dataopsEmpty.said.relationsFirstLost', params: { count: 1200 } });
  });

  it('names the lookups that keep the records of an emptying that sent nothing', () => {
    expect(emptyingReasonWords('kept by Case.AccountId, Lead__c.Account__c')).toEqual({
      key: 'dataopsEmpty.said.keptBy',
      params: { lookups: 'Case.AccountId, Lead__c.Account__c' },
    });
    expect(emptyingReasonWords('kept by what blocks them')?.key).toBe(
      'dataopsEmpty.said.keptByBlockers',
    );
  });

  it('gives those every delete gives', () => {
    expect(
      emptyingReasonWords('Status set to Draft for the delete, then back to Activated.'),
    ).toEqual({
      key: 'removalReasons.draftGivenBack',
      params: { draft: 'Draft', status: 'Activated' },
    });
  });

  it("does not know the org's own words, nor a sentence it only begins", () => {
    for (const said of [
      'DELETE_FAILED: a Case still names it in AccountId',
      'A file is never deleted for good: that takes a Bulk API job.',
      '',
    ]) {
      expect(emptyingReasonWords(said)).toBeUndefined();
    }
  });

  it('names each key of its own once', () => {
    const keys = emptyingReasonKeys();
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.every((key) => /^dataopsEmpty\.(?:said|options)\./.test(key))).toBe(true);
  });
});
