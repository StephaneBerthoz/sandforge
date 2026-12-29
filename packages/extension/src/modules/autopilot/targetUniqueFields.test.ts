import { describe, expect, it } from 'vitest';
import type { AutopilotAnonymizationRule } from '@sandforge/shared';

import { onTheTargetsUniqueFields } from './targetUniqueFields.js';

const rule = (objectApiName: string, fieldApiName: string): AutopilotAnonymizationRule => ({
  objectApiName,
  fieldApiName,
  method: 'mask',
  piiCategory: 'PII',
  aiConfidence: 1,
  userOverridden: false,
});

const RULES = [
  rule('Contact', 'Passport__c'),
  rule('Contact', 'Phone'),
  rule('Lead', 'Passport__c'),
];

describe('onTheTargetsUniqueFields', () => {
  it('says unique the rule over a field the target alone holds so, and gives the object’s rules', async () => {
    const said = await onTheTargetsUniqueFields(RULES, 'Contact', async () => [
      { name: 'Passport__c', unique: true },
      { name: 'Phone', unique: false },
    ]);

    expect(said).toEqual([{ ...RULES[0], unique: true }, RULES[1]]);
    expect(RULES[0]).not.toHaveProperty('unique');
  });

  it('keeps what the source said of them when the target cannot be described', async () => {
    const unique = { ...RULES[0], unique: true as const };

    expect(
      await onTheTargetsUniqueFields([unique, RULES[1]], 'Contact', async () => {
        throw new Error('INVALID_SESSION_ID');
      }),
    ).toEqual([unique, RULES[1]]);
    expect(await onTheTargetsUniqueFields(RULES, 'Contact')).toEqual([RULES[0], RULES[1]]);
  });
});
