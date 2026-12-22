import { describe, expect, it } from 'vitest';
import { groupImportNotes } from './import-notes.js';

describe('groupImportNotes', () => {
  it('says once, of every object, what is said of several', () => {
    expect(
      groupImportNotes([
        { code: 'contactPoints' },
        { code: 'upsertKey', object: 'Account', detail: 'Name' },
        { code: 'notMaster', object: 'Account' },
        { code: 'upsertKey', object: 'Region__c', detail: 'Name' },
        { code: 'upsertKey', object: 'Contact', detail: 'LastName, FirstName' },
        { code: 'notMaster', object: 'Contact' },
      ]),
    ).toEqual([
      { code: 'contactPoints', objects: [] },
      { code: 'upsertKey', detail: 'Name', objects: ['Account', 'Region__c'] },
      { code: 'notMaster', objects: ['Account', 'Contact'] },
      { code: 'upsertKey', detail: 'LastName, FirstName', objects: ['Contact'] },
    ]);
  });

  it('keeps a note on the file apart from one on an object that names the same', () => {
    expect(
      groupImportNotes([
        { code: 'settings', detail: 'bulkApiVersion' },
        { code: 'settings', object: 'Account', detail: 'bulkApiVersion' },
        { code: 'duplicate', object: 'Case', detail: 'objects[3]' },
        { code: 'duplicate', object: 'Case', detail: 'objects[3]' },
      ]),
    ).toEqual([
      { code: 'settings', detail: 'bulkApiVersion', objects: [] },
      { code: 'settings', detail: 'bulkApiVersion', objects: ['Account'] },
      { code: 'duplicate', detail: 'objects[3]', objects: ['Case'] },
    ]);
  });
});
