import { describe, expect, it } from 'vitest';
import { refusalWords } from './refusal-words.js';
import { RUN_FAILED } from './run-failures.js';

describe('why a run failed', () => {
  it.each([
    ['No record could be synced.', 'notSynced'],
    ['Nothing this run created could be deleted.', 'notDeleted'],
    ['No record this load created could be deleted.', 'notDeleted'],
    ['Nothing the undo set out to write went through: its result says why.', 'undo'],
  ])('says "%s" by its key', (text, key) => {
    expect(refusalWords(text)).toEqual([{ key: `refusals.runFailed.${key}`, params: {} }]);
  });

  it('holds the records the org refused as a figure', () => {
    expect(refusalWords('The org refused the 1200 record(s)')).toEqual([
      { key: 'refusals.runFailed.orgRefused', params: { number: '1200' } },
    ]);
  });

  it('tells the records someone changed as they waited from those the org refused', () => {
    expect(
      refusalWords('3 record(s) changed as their update waited to go again, and left so'),
    ).toEqual([{ key: 'refusals.runFailed.changedMeanwhile', params: { number: '3' } }]);
  });

  it('gives why an object cannot be matched on a field in words of their own', () => {
    expect(
      refusalWords(
        'Product2 is matched on Family__c, which is of type base64. Match it on another field: ' +
          "its externalId in an SFDMU export, or its matchKey under the configuration's matched " +
          'objects.',
      ),
    ).toEqual([
      {
        key: 'refusals.runFailed.matchedOn',
        params: {
          apiName: 'Product2',
          field: 'Family__c',
          cause: [{ key: 'refusals.notAKey.ofType', params: { type: 'base64' } }],
        },
      },
    ]);
  });

  it('keeps what the org said of a read that broke as the org said it', () => {
    expect(
      refusalWords(
        'The Contact records related to those of the other objects could not be read from the ' +
          'source (INVALID_FIELD: No such column (Region__c)), so nothing was written.',
      ),
    ).toEqual([
      {
        key: 'refusals.runFailed.relatedUnread',
        params: { apiName: 'Contact', why: 'INVALID_FIELD: No such column (Region__c)' },
      },
    ]);
  });

  it('names each line once', () => {
    const keys = RUN_FAILED.flatMap((line) => line.keys);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
