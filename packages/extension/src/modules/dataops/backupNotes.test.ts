import { describe, expect, it } from 'vitest';

import { addNotes, countRows, listedNotes, notedObjects, notesWords } from './backupNotes.js';

describe('what a backup says of the rows it holds', () => {
  it('counts the archived tasks of each page', () => {
    const read = { objectApiName: 'Task', recordCount: 0 };
    countRows(read, [{ IsArchived: true }, { IsArchived: false }]);
    countRows(read, [{ IsArchived: true }]);
    expect(read).toEqual({ objectApiName: 'Task', recordCount: 3, archived: 2 });
  });

  it('adds up what the slices of a set say', () => {
    const held = { objectApiName: 'Task' };
    for (const slice of [{ archived: 2 }, {}, { archived: 1 }]) addNotes(held, slice);
    expect(held).toEqual({ objectApiName: 'Task', archived: 3 });
  });

  it('names the encrypted fields it did not keep, once for all the slices of a set', () => {
    const held = { objectApiName: 'Contact' };
    for (const slice of [{ notKept: ['SSN__c'] }, { notKept: ['SSN__c'] }]) addNotes(held, slice);
    expect(notedObjects([held])).toEqual([{ objectApiName: 'Contact', notKept: ['SSN__c'] }]);
    expect(notesWords([held])).toEqual([
      'Contact: SSN__c not kept, encrypted fields: the user SandForge connects as lacks View ' +
        'Encrypted Data, and a restore leaves them as the org holds them',
    ]);
    expect(listedNotes(held)).toBe('(without SSN__c)');
  });

  it('never says a permission the org would not read lacks, in a slice as in the set', () => {
    const held = { objectApiName: 'Contact' };
    const slice = { notKept: ['SSN__c'], encryptedUnread: 'ECONNRESET' };
    for (const said of [slice, { notKept: ['SSN__c'] }]) addNotes(held, said);
    expect(notedObjects([held])).toEqual([{ objectApiName: 'Contact', ...slice }]);
    expect(notesWords([held])).toEqual([
      'Contact: SSN__c not kept, encrypted fields: whether the user SandForge connects as has ' +
        'View Encrypted Data could not be read (ECONNRESET), and a restore leaves them as the ' +
        'org holds them',
    ]);
  });

  it("tells a file's content from the encrypted fields, among the fields it did not keep", () => {
    const held = { objectApiName: 'Doc__c' };
    addNotes(held, { notKept: ['SSN__c', 'Body'], fileContents: ['Body'] });
    expect(notedObjects([held])).toEqual([
      { objectApiName: 'Doc__c', notKept: ['SSN__c', 'Body'], fileContents: ['Body'] },
    ]);
    const [encrypted, files, ...others] = notesWords([held]);
    expect(encrypted).toMatch(/^Doc__c: SSN__c not kept, encrypted fields/);
    expect(files).toBe(
      'Doc__c: Body not kept, the content of files, which the org answers as an address: a ' +
        'restore leaves it as the org holds it',
    );
    expect(others).toEqual([]);
    expect(listedNotes(held)).toBe('(without SSN__c, Body)');
  });

  it('names the fields a restore leaves as the org holds them, and not as fields it lacks', () => {
    const held = { objectApiName: 'Case' };
    for (const slice of [{ notWritable: ['ClosedDate'] }, { notWritable: ['ClosedDate'] }]) {
      addNotes(held, slice);
    }
    expect(notedObjects([held])).toEqual([{ objectApiName: 'Case', notWritable: ['ClosedDate'] }]);
    expect(notesWords([held])).toEqual([
      'Case: ClosedDate kept, and a restore leaves them as the org holds them, naming the records ' +
        'that then hold another value: Salesforce sets them itself, or the user SandForge ' +
        'connects as has no edit access to them',
    ]);
    expect(listedNotes(held)).toBe('');
  });

  it('is nothing for an object with nothing to say', () => {
    const objects = [{ objectApiName: 'Contact' }, { objectApiName: 'Task', archived: 2 }];
    expect(notedObjects(objects)).toEqual([{ objectApiName: 'Task', archived: 2 }]);
    expect(notesWords(objects)).toEqual(['Task: 2 archived record(s) among them']);
    expect(objects.map(listedNotes)).toEqual(['', '(2 archived)']);
  });
});
