import { describe, expect, it } from 'vitest';

import type { DescribedField } from './DataQualityScanner.js';
import { holdersOf } from './fieldHolders.js';

const field = (name: string, filterable = true): DescribedField => ({
  name,
  label: name,
  type: name === 'IsPersonAccount' ? 'boolean' : 'string',
  filterable,
});

describe('holdersOf', () => {
  const account = { name: 'Account', fields: [field('IsPersonAccount'), field('Badge__pc')] };

  it('holds to the person accounts the fields of an account only they carry', () => {
    for (const name of ['Badge__pc', 'Home__City__ps', 'PersonEmail', 'LastName']) {
      expect(holdersOf(account, name)).toBe('IsPersonAccount = true');
    }
  });

  it('holds to nothing a field of every account, nor one of another object', () => {
    for (const name of ['Industry', 'Tier__c', 'Personal_Note__c', 'Phone']) {
      expect(holdersOf(account, name)).toBeUndefined();
    }
    expect(holdersOf({ ...account, name: 'Contact' }, 'LastName')).toBeUndefined();
  });

  it('holds to nothing in an org that has no such flag, or does not filter on it', () => {
    expect(holdersOf({ name: 'Account', fields: [] }, 'Badge__pc')).toBeUndefined();
    expect(
      holdersOf({ name: 'Account', fields: [field('IsPersonAccount', false)] }, 'Badge__pc'),
    ).toBeUndefined();
  });
});
