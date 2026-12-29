import { describe, expect, it } from 'vitest';

import type { FrozenPicklistAdjustment } from '../types/frozen.types.js';
import { picklistValuesRewritten } from './picklist-values-rewritten.js';

const adjusted = (over: Partial<FrozenPicklistAdjustment>): FrozenPicklistAdjustment => ({
  objectApiName: 'Account',
  field: 'Tier__c',
  referenceId: 'Account-000001',
  value: 'kim@example.org',
  rule: { action: 'clear' },
  scope: 'global',
  ...over,
});

describe('picklistValuesRewritten', () => {
  it('counts the records by field, by what refused the value and by what is written instead, and holds none of the values', () => {
    const other = { action: 'replace', value: 'Other' } as const;

    const lines = picklistValuesRewritten([
      adjusted({}),
      adjusted({ rule: other }),
      adjusted({ value: 'Gold', referenceId: 'Account-000002' }),
      adjusted({ scope: 'record-type' }),
      adjusted({ objectApiName: 'Contact' }),
      adjusted({ rule: other, referenceId: 'Account-000003' }),
    ]);

    expect(lines).toEqual([
      { objectApiName: 'Account', field: 'Tier__c', scope: 'global', records: 2 },
      {
        objectApiName: 'Account',
        field: 'Tier__c',
        scope: 'global',
        records: 2,
        replacedWith: 'Other',
      },
      { objectApiName: 'Account', field: 'Tier__c', scope: 'record-type', records: 1 },
      { objectApiName: 'Contact', field: 'Tier__c', scope: 'global', records: 1 },
    ]);
    expect(JSON.stringify(lines)).not.toMatch(/kim@example\.org|Gold/);
  });

  it('says nothing when every value is taken', () => {
    expect(picklistValuesRewritten([])).toEqual([]);
  });
});
