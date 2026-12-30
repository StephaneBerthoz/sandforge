import { describe, expect, it } from 'vitest';
import type { LoadWritten } from './FrozenDatasetLoader.js';
import { leftOfTheLoad, leftWords, lockResentPart } from './stoppedLoad.js';

/** What a load wrote before it stopped: nothing, but what a test gives. */
function written(over: Partial<LoadWritten> = {}): LoadWritten {
  return {
    perObject: [],
    placeholders: [],
    purge: { deleted: {}, deactivated: {} },
    ...over,
  } as unknown as LoadWritten;
}

const OBJECTS = [
  { objectApiName: 'Account', referenceIds: ['Account-1', 'Account-2'] },
  { objectApiName: 'Contact', referenceIds: ['Contact-1', 'Contact-2', 'Contact-3'] },
  { objectApiName: 'Case', referenceIds: ['Case-1'] },
];

describe('what a stopped load still had to do', () => {
  it('counts the records of the objects it never got to, and those of the call it was cut in', () => {
    const left = leftOfTheLoad({
      objects: OBJECTS,
      perObject: [{ objectApiName: 'Account' }, { objectApiName: 'Contact', notInserted: 2 }],
      pending: [],
      statuses: [],
      mapping: new Map([
        ['Account-1', '001A'],
        ['Account-2', '001B'],
        ['Contact-1', '003A'],
      ]),
    });

    expect(left).toEqual({
      records: [
        { objectApiName: 'Contact', records: 2 },
        { objectApiName: 'Case', records: 1 },
      ],
      lookups: [],
      statuses: [],
    });
  });

  it('counts none of the records the target refused: the load had come to them', () => {
    expect(
      leftOfTheLoad({
        objects: OBJECTS.slice(0, 1),
        perObject: [{ objectApiName: 'Account' }],
        pending: [],
        statuses: [],
        mapping: new Map([['Account-1', '001A']]),
      }),
    ).toBeUndefined();
  });

  it('counts by field the lookups of the records written, and leaves out one at a record refused', () => {
    const pending = [
      { referenceId: 'Account-1', targetReferenceId: 'Contact-1' },
      { referenceId: 'Account-2', targetReferenceId: 'Contact-3' },
      // Contact-2 was refused: no load sets the lookup at it.
      { referenceId: 'Account-1', targetReferenceId: 'Contact-2' },
      // Never written: its record goes in with the reload.
      { referenceId: 'Account-9', targetReferenceId: 'Contact-1' },
    ].map((one) => ({ objectApiName: 'Account', field: 'Main__c', ...one }));

    expect(
      leftOfTheLoad({
        objects: OBJECTS.slice(0, 2),
        perObject: [{ objectApiName: 'Account' }, { objectApiName: 'Contact' }],
        pending,
        statuses: [],
        mapping: new Map([
          ['Account-1', '001A'],
          ['Account-2', '001B'],
          ['Contact-1', '003A'],
          ['Contact-3', '003C'],
        ]),
      }),
    ).toEqual({
      records: [],
      lookups: [{ objectApiName: 'Account', field: 'Main__c', records: 2 }],
      statuses: [],
    });
  });

  it('counts a lookup at a record that was still to come', () => {
    expect(
      leftOfTheLoad({
        objects: OBJECTS.slice(0, 2),
        perObject: [{ objectApiName: 'Account' }],
        pending: [
          {
            objectApiName: 'Account',
            referenceId: 'Account-1',
            field: 'Main__c',
            targetReferenceId: 'Contact-1',
          },
        ],
        statuses: [],
        mapping: new Map([
          ['Account-1', '001A'],
          ['Account-2', '001B'],
        ]),
      }),
    ).toEqual({
      records: [{ objectApiName: 'Contact', records: 3 }],
      lookups: [{ objectApiName: 'Account', field: 'Main__c', records: 1 }],
      statuses: [],
    });
  });

  it('counts by object the records written as drafts whose own status it had still to set', () => {
    expect(
      leftOfTheLoad({
        objects: [{ objectApiName: 'Order', referenceIds: ['Order-1', 'Order-2', 'Order-3'] }],
        perObject: [{ objectApiName: 'Order' }],
        pending: [],
        statuses: [
          { objectApiName: 'Order', referenceId: 'Order-1' },
          { objectApiName: 'Order', referenceId: 'Order-2' },
          { objectApiName: 'Contract', referenceId: 'Contract-1' },
          // Refused as it was written: it has no status to be given.
          { objectApiName: 'Order', referenceId: 'Order-3' },
        ],
        mapping: new Map([
          ['Order-1', '801A'],
          ['Order-2', '801B'],
          ['Contract-1', '800A'],
        ]),
      }),
    ).toEqual({
      records: [],
      lookups: [],
      statuses: [
        { objectApiName: 'Order', records: 2 },
        { objectApiName: 'Contract', records: 1 },
      ],
    });
  });

  it('says it in a sentence, and nothing of a load that left nothing', () => {
    expect(
      leftWords({
        records: [
          { objectApiName: 'Contact', records: 60 },
          { objectApiName: 'Case', records: 12 },
        ],
        lookups: [{ objectApiName: 'Account', field: 'Main__c', records: 3 }],
        statuses: [{ objectApiName: 'Order', records: 2 }],
      }),
    ).toBe(
      ' Still to write (Contact: 60, Case: 12). Lookups still to set (Account.Main__c: 3). ' +
        'Statuses still to set, the records created still drafts (Order: 2).',
    );
    expect(leftWords(undefined)).toBe('');
  });
});

describe('what the error of a stopped load carries', () => {
  it('says nothing of a lock no write of it met', () => {
    expect(lockResentPart(written())).toEqual({});
  });
});
