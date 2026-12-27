import { describe, expect, it } from 'vitest';
import type { ConflictRecord } from '@sandforge/shared';
import { leaveTextsOut, requiredTextsOf, textsThatMaySayAName } from './textsLeftOut.js';
import { RunNames } from '../dataops/runNames.js';

const TEXTS = new Set(['subject', 'note__c', 'code__c']);

describe('textsThatMaySayAName', () => {
  const of = (value: unknown, lacking: 'people' | 'companies' = 'people'): boolean =>
    textsThatMaySayAName({ Subject: value }, TEXTS, lacking).has('Subject');

  it('takes two words for a person, one for a company, and no code, number or value of another type', () => {
    for (const text of ['Marie Dupont called', 'DUPONT,Marie', 'call Dupont/Marie']) {
      expect(of(text), text).toBe(true);
    }
    for (const text of ['Gold', 'REF-2026-0042', 'SKU_12', '12 500', '', null, 42]) {
      expect(of(text), String(text)).toBe(false);
    }
    expect(of('Orange', 'companies')).toBe(true);
    expect(of('2026-0042', 'companies')).toBe(false);
    expect(textsThatMaySayAName({ Name: 'Marie Dupont' }, TEXTS, 'people').size).toBe(0);
  });

  it('takes every text a run finds the name of a person in', () => {
    const names = new RunNames();
    names.addPerson({ id: '003000000000001', first: 'Jean-Pierre', last: "O'Brien" }, () => ({
      first: 'Paul',
      last: 'Durand',
    }));
    for (const text of [
      "Jean-Pierre O'Brien",
      "O'Brien, Jean-Pierre",
      "met O'BRIEN Jean-Pierre at noon",
      "Jean-Pierre\u00a0O'Brien",
      "Jean-Pierre\nO'Brien",
      "jean-pierre.o'brien",
    ]) {
      expect(names.foundIn(text), text).toHaveLength(1);
      expect(of(text), text).toBe(true);
    }
  });
});

describe('leaveTextsOut', () => {
  const required = requiredTextsOf([
    { name: 'Subject', nillable: false, length: 255 },
    { name: 'Code__c', nillable: false, length: 5 },
    { name: 'Name', nillable: false, defaultedOnCreate: true },
    { name: 'Note__c', nillable: true },
  ]);
  const row = { Ext__c: 'X-1', Subject: 'Marie Dupont', Note__c: 'for Marie Dupont', Rank__c: 2 };
  const unsure = [new Set(['Subject', 'Note__c'])];
  const leave = (
    held: boolean | undefined,
    over: Partial<Parameters<typeof leaveTextsOut>[0]> = {},
  ) =>
    leaveTextsOut({
      objectConfig: { addOnFields: [] },
      records: [row],
      unsure,
      keyField: 'Ext__c',
      held: () => held,
      required,
      ...over,
    });

  it('keeps what a record the target holds has, and gives a new one a token where it must hold a text', () => {
    expect(leave(true)).toMatchObject({ records: [{ Ext__c: 'X-1', Rank__c: 2 }], left: 2 });
    expect(leave(true).records[0]).not.toHaveProperty('Subject');
    expect(leave(false).records).toEqual([{ Ext__c: 'X-1', Subject: '[REDACTED]', Rank__c: 2 }]);
    // Within the length of its field; one the target fills in itself needs none.
    expect([...required]).toEqual([
      ['subject', '[REDACTED]'],
      ['code__c', '[REDA'],
    ]);
    // The rows it was given stay as they were.
    expect(row.Subject).toBe('Marie Dupont');
  });

  it('says what a record it cannot tell of takes if it is created, and leaves the text out of it', () => {
    const { records, ifCreated } = leave(undefined);
    expect(records).toEqual([{ Ext__c: 'X-1', Rank__c: 2 }]);
    expect([...ifCreated]).toEqual([[0, { Subject: '[REDACTED]' }]]);
  });

  it('keeps a value an add-on of the configuration wrote over the text', () => {
    const addOn = { fieldApiName: 'Subject', value: 'Test case', overwriteExisting: true };
    const { records, left } = leave(false, {
      objectConfig: { addOnFields: [addOn] },
      records: [{ ...row, Subject: 'Test case' }],
    });
    expect(records[0].Subject).toBe('Test case');
    expect(left).toBe(1);
  });

  it('takes out of a conflict the texts that differ alone, and leaves whole a row the target holds as it is', () => {
    const conflict: ConflictRecord = {
      objectApiName: 'Case',
      recordId: 'X-1',
      conflictFields: ['Subject', 'Rank__c'],
      sourceValues: { Subject: 'Marie Dupont', Rank__c: 2 },
      targetValues: { Subject: 'Anne Durand', Rank__c: 1 },
    };
    const settled = leave(true, { conflicts: [conflict] });
    expect(settled.records).toEqual([{ Ext__c: 'X-1', Note__c: 'for Marie Dupont', Rank__c: 2 }]);
    expect(settled.conflicts).toEqual([
      {
        ...conflict,
        conflictFields: ['Rank__c'],
        sourceValues: { Rank__c: 2 },
        targetValues: { Rank__c: 1 },
      },
    ]);
    expect(leave(true, { conflicts: [] })).toMatchObject({ records: [row], left: 0 });
    // One it adds has no text of the target's to keep.
    expect(leave(false, { conflicts: [] }).left).toBe(2);
  });
});
