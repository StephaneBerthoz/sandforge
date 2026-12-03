import { describe, it, expect } from 'vitest';

import {
  OWN_OBJECT_COUNT_BOUND,
  OWN_OBJECTS_COUNTED,
  emptyOwnObjects,
  type OrgOwnObject,
} from './own-objects.types.js';
import { SAMPLE_DATA_CEILING } from './smart-action.types.js';

describe('emptyOwnObjects', () => {
  it('names the objects counted at no record, in the order given, and no other', () => {
    const objects: OrgOwnObject[] = [
      { apiName: 'Invoice__c', label: 'Invoice', records: 0 },
      { apiName: 'Payment__c', label: 'Payment', records: 12 },
      { apiName: 'Delivery__c', label: 'Delivery' },
      { apiName: 'Agency__c', label: 'Agency', records: 0 },
      { apiName: 'Shipment__c', label: 'Shipment', records: OWN_OBJECT_COUNT_BOUND },
    ];

    expect(emptyOwnObjects(objects)).toEqual(['Invoice__c', 'Agency__c']);
  });

  it('names none of an object whose records were not counted: an unknown count is no empty object', () => {
    expect(emptyOwnObjects([{ apiName: 'Invoice__c', label: 'Invoice' }])).toEqual([]);
  });
});

describe('the bounds of the read', () => {
  it('counts up to the ceiling under which the recommendation calls an object one to fill', () => {
    expect(OWN_OBJECT_COUNT_BOUND).toBe(SAMPLE_DATA_CEILING);
  });

  it('counts the records of a bounded number of objects', () => {
    expect(OWN_OBJECTS_COUNTED).toBeGreaterThan(0);
    expect(Number.isInteger(OWN_OBJECTS_COUNTED)).toBe(true);
  });
});
