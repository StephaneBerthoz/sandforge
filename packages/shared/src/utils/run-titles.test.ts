import { describe, expect, it } from 'vitest';
import { RUN_NOUNS } from './run-notes.js';
import { runTitleKeys, runTitleWordings, runTitleWords } from './run-titles.js';

const RECORD_ID = '750000000000001AAA';

describe('what a clone calls the records a line is about', () => {
  it('tells a lookup, a value or a record type, and how many records hold it', () => {
    expect(runTitleWords('AccountId → Account (1 record)')).toEqual({
      key: 'runNotes.title.records.of',
      params: { field: 'AccountId → Account', count: 1 },
    });
    expect(runTitleWords('RecordType=ns__Retail (12 records)')).toEqual({
      key: 'runNotes.title.records.of',
      params: { field: 'RecordType=ns__Retail', count: 12 },
    });
    expect(runTitleWords('named by PricebookEntry.Product2Id (2 records)')).toEqual({
      key: 'runNotes.title.records.namedBy',
      params: { field: 'PricebookEntry.Product2Id', count: 2 },
    });
    expect(runTitleWords('FeedItemId → tracked change (4 records)')).toEqual({
      key: 'runNotes.title.records.lookupAt',
      params: {
        field: 'FeedItemId',
        noun: [{ key: 'runNotes.noun.trackedChange', params: {} }],
        count: 4,
      },
    });
  });

  it('tells a lookup at an object from one at what the platform calls the same', () => {
    expect(runTitleWords('OwnerId → User (2 records)')).toEqual({
      key: 'runNotes.title.records.of',
      params: { field: 'OwnerId → User', count: 2 },
    });
    expect(runTitleWords('RelationId → user (2 records)')).toEqual({
      key: 'runNotes.title.records.lookupAt',
      params: { field: 'RelationId', noun: [{ key: 'runNotes.noun.user', params: {} }], count: 2 },
    });
  });

  it.each([
    ['Account batch 2/3: 200 records not written', 'notWritten.inCall'],
    ['Account batch 2/3 (Bulk API job): 1 record may have been written', 'mayBeWritten.inJob'],
    ['Account, sent again: 1 record may have been written', 'mayBeWritten.sentAgain'],
    ['Account batch failed', 'callFailed'],
    ['Account, Contact: 12 lookups not sent', 'lookupsNotSent'],
    ['Account: a Bulk API job of 400 updates was lost', 'jobLost'],
    [`Bulk API job ${RECORD_ID}`, 'job'],
    ['Order: at least 4 left out under ParentId', 'leftOut.atLeastUnder'],
    ['Order: 4 left out', 'leftOut.counted'],
    ['Contact (1 lookup left as it is)', 'lookupsLeft'],
    ['Account 001000000000001AAA: Owner_Contact__c not set', 'lookupNotSet'],
    [
      'Contact 003000000000001AAA, 003000000000002AAA and 1 more: ReportsToId not set',
      'lookupNotSetOnMore',
    ],
    ['003000000000001AAA, 003000000000002AAA and 1 more: ReportsToId', 'lookupOnMore'],
    ['Order (3 left as drafts)', 'leftDrafts'],
    ['(record type Retail → the default)', 'recordTypeDefault'],
    ['(record type Retail → Trade)', 'recordType'],
    ['(target describe failed)', 'describeFailed'],
    ['(target describe failed — falling back to source schema)', 'describedBySource'],
    [
      '(more rows, which the Order records read after it cannot be written without)',
      'readForRequired',
    ],
    ['Case batch 1/3, by REST: 2 records not written', 'notWritten.byRest'],
    ['Case batch 1/3, by REST: 1 record may have been written', 'mayBeWritten.byRest'],
    ['(latest versions of the files)', 'filesLatest'],
    ['Case: at least 2 left out by its filter', 'byFilter.atLeast'],
    ['Case: left out, not read under Account and Contact, not counted', 'notUnder.notCounted'],
    ['6 more', 'more'],
    ['(empty)', 'noField'],
    ['Order (6 more)', 'moreOfThem'],
  ])('tells: %s', (title, key) => {
    expect(runTitleWords(title)?.key).toBe(`runNotes.title.${key}`);
  });

  it('recognizes the name of no record', () => {
    for (const name of [
      `Order ${RECORD_ID} Status=Activated`,
      `Id=${RECORD_ID} matchValue=null`,
      'Name=Acme Industry=null',
      'Name=Acme (3 more)',
      'note.txt (12 KB)',
      `Account/${RECORD_ID}`,
      'Order (6 more) Order (3 more)',
    ]) {
      expect(runTitleWords(name), name).toBeUndefined();
    }
  });

  it('gives with the wordings of the titles the nouns they name rows by', () => {
    expect(runTitleWordings()).toEqual(expect.arrayContaining(RUN_NOUNS.map(({ said }) => said)));
  });

  it('says each under a key of its own', () => {
    expect(runTitleKeys().every((key) => key.startsWith('runNotes.title.'))).toBe(true);
    expect(runTitleKeys()).toHaveLength(runTitleWordings().length - RUN_NOUNS.length);
  });
});
