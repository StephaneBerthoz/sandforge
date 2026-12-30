import { describe, expect, it } from 'vitest';
import { frozenAuditObjects, frozenContactPointsAudit, loadedRecords } from './frozenLoadCounts.js';

type Loaded = Parameters<typeof loadedRecords>[0];

/** A load that wrote 2 accounts, linked 3, was refused a contact, made an owner and removed a case. */
const LOADED = {
  perObject: [
    { objectApiName: 'Account', inserted: 2, reused: 3, skippedDuplicates: [], failed: [] },
    {
      objectApiName: 'Contact',
      inserted: 0,
      reused: 0,
      notInserted: 4,
      skippedDuplicates: [],
      failed: [{ objectApiName: 'Contact', referenceId: 'C1', errors: ['REFUSED'] }],
    },
  ],
  placeholders: [{ placeholderObjectApiName: 'Account' }],
  purge: { deleted: { Case: 1 }, deactivated: {}, failures: [] },
} as unknown as Loaded;

describe('frozenAuditObjects', () => {
  it('counts per object what a load created, removed and had refused, and what it never sent', () => {
    expect(frozenAuditObjects(LOADED)).toEqual([
      expect.objectContaining({ objectApiName: 'Account', created: 3, failed: 0 }),
      expect.objectContaining({ objectApiName: 'Contact', created: 0, failed: 1, notSent: 4 }),
      expect.objectContaining({ objectApiName: 'Case', deleted: 1 }),
    ]);
  });

  it('counts whole each object of the dataset a stop came before', () => {
    expect(
      frozenAuditObjects({
        ...LOADED,
        left: { records: [{ objectApiName: 'Order', records: 5 }], lookups: [], statuses: [] },
      }),
    ).toContainEqual({
      objectApiName: 'Order',
      created: 0,
      updated: 0,
      deleted: 0,
      failed: 0,
      notSent: 5,
    });
  });
});

/** A load whose contacts were refused for an address, a phone and a picklist. */
const refusedOn = (rows: number, otherFormOnly?: number): Loaded =>
  ({
    ...LOADED,
    perObject: [
      {
        objectApiName: 'Contact',
        inserted: 9,
        reused: 0,
        skippedDuplicates: [],
        failed: [],
        writtenWithoutFields: {
          rows,
          ...(otherFormOnly ? { otherFormOnly } : {}),
          fields: [
            {
              field: 'Email',
              reason: 'No',
              refusedBy: 'validation-rule',
              rows: 4,
              otherForm: true,
            },
            {
              field: 'Phone',
              reason: 'No',
              refusedBy: 'validation-rule',
              rows: 2,
              otherForm: true,
            },
            {
              field: 'Phone',
              reason: 'No',
              refusedBy: 'validation-rule',
              rows: 1,
              contactPoint: true,
            },
            { field: 'Tier__c', reason: 'No', refusedBy: 'restricted-picklist', rows: 1 },
          ],
        },
      },
    ],
  }) as unknown as Loaded;

describe('the records a load wrote again without a field, or with another form of it', () => {
  it('counts short of a field those that lack one, and none that holds them all', () => {
    expect(frozenAuditObjects(refusedOn(6, 4))[0]).toMatchObject({ writtenWithoutFields: 2 });
    expect(frozenAuditObjects(refusedOn(6, 6))[0]).not.toHaveProperty('writtenWithoutFields');
    expect(frozenAuditObjects(refusedOn(6))[0]).toMatchObject({ writtenWithoutFields: 6 });
  });

  it('counts the emails and phones held under another form and those left out, as a clone’s entry does', () => {
    expect(frozenContactPointsAudit(refusedOn(6, 4))).toEqual({
      contactPointOtherForm: 6,
      contactPointWithoutField: 1,
    });
    expect(frozenContactPointsAudit(LOADED)).toEqual({});
  });
});

describe('loadedRecords', () => {
  it('counts every record a load went through, those it found and kept with the others', () => {
    const whole = { ...LOADED, perObject: LOADED.perObject.slice(0, 1) };
    expect(loadedRecords(whole)).toEqual({ records: 7 });
  });

  it('counts them out of what a stopped load was to go through, the objects it never reached among it', () => {
    expect(loadedRecords(LOADED)).toEqual({ records: 8, of: 12 });
    expect(
      loadedRecords({
        ...LOADED,
        left: { records: [{ objectApiName: 'Order', records: 5 }], lookups: [], statuses: [] },
      }),
    ).toEqual({ records: 8, of: 17 });
  });
});
