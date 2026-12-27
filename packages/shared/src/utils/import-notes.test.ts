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

  it('keeps apart the same key through a relationship whose lookup differs from one object to another', () => {
    const note = { code: 'unnamedParentKey', detail: 'Lead_Contact__r.Email' } as const;
    expect(
      groupImportNotes([
        { ...note, object: 'Site__c', lookup: 'Lead_Contact__c' },
        { ...note, object: 'Visit__c', lookup: 'Contact__c' },
        { ...note, object: 'Room__c', lookup: 'Lead_Contact__c' },
      ]),
    ).toEqual([
      { ...note, lookup: 'Lead_Contact__c', objects: ['Site__c', 'Room__c'] },
      { ...note, lookup: 'Contact__c', objects: ['Visit__c'] },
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
