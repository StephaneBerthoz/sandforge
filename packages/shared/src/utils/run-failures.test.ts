import { describe, expect, it } from 'vitest';
import { runFailureKeys, runFailureWords } from './run-failures.js';

describe('runFailureWords', () => {
  it.each([
    ['No record could be synced.', 'common.runFailed.notSynced'],
    ['Nothing this run created could be deleted.', 'common.runFailed.notDeleted'],
    ['No record this load created could be deleted.', 'common.runFailed.notDeleted'],
    [
      'Nothing the undo set out to write went through: its result says why.',
      'common.runFailed.undo',
    ],
  ])('says "%s" by its key', (text, key) => {
    expect(runFailureWords(text)).toEqual({ key, params: {} });
  });

  it('holds the records the org refused as a count', () => {
    expect(runFailureWords('The org refused the 1200 record(s)')).toEqual({
      key: 'common.runFailed.orgRefused',
      params: { count: 1200 },
    });
  });

  it('gives why an object cannot be matched on a field in words of their own', () => {
    expect(
      runFailureWords(
        'Product2 is matched on Family__c, which is of type base64. Match it on another field: ' +
          "its externalId in an SFDMU export, or its matchKey under the configuration's matched " +
          'objects.',
      ),
    ).toEqual({
      key: 'common.runFailed.matchedOn',
      params: { apiName: 'Product2', field: 'Family__c', type: 'base64' },
      cause: 'common.runFailed.cause.ofType',
    });
  });

  it('keeps what the org said of a read that broke as the org said it', () => {
    expect(
      runFailureWords(
        'The Contact records related to those of the other objects could not be read from the ' +
          'source (INVALID_FIELD: No such column (Region__c)), so nothing was written.',
      ),
    ).toEqual({
      key: 'common.runFailed.relatedUnread',
      params: { apiName: 'Contact', why: 'INVALID_FIELD: No such column (Region__c)' },
    });
  });

  it('knows nothing of what an org answered', () => {
    expect(runFailureWords('INVALID_SESSION_ID: Session expired or invalid')).toBeUndefined();
    expect(runFailureWords('')).toBeUndefined();
  });

  it('names each key once', () => {
    const keys = runFailureKeys();
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain('common.runFailed.cause.formula');
  });
});
