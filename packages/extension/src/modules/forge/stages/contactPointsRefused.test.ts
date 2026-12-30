import { describe, expect, it } from 'vitest';
import type { UnreachableField } from './contactPointForms.js';
import { refusedForAValue, valuesRefused } from './contactPointsRefused.js';

/** The one field the write made unreachable. */
const fieldOf = (field: string): UnreachableField | undefined =>
  field.toLowerCase() === 'email' ? { kind: 'email', maxLength: 80 } : undefined;

describe('valuesRefused — a write that leaves out nothing but what the target does not take', () => {
  const refused = (statusCode: string, ...fields: string[]) => [
    { statusCode, message: 'as the org says it', fields },
  ];
  const row = { LastName: 'Doe', Email: 'someone@expressl&t.net', Badge__c: 'B1' };
  const keeps = (): undefined => undefined;

  it('leaves out an address the target takes for none, made unreachable or kept as read', () => {
    for (const of of [fieldOf, keeps]) {
      expect(
        valuesRefused(refused('INVALID_EMAIL_ADDRESS', 'Email'), row, { fieldOf: of }),
      ).toMatchObject([{ field: 'Email', refusedBy: 'invalid-email' }]);
    }
  });

  it('never leaves out one the target requires, nor the field an upsert matches by', () => {
    const details = refused('INVALID_EMAIL_ADDRESS', 'Email');

    expect(
      valuesRefused(details, row, { fieldOf: keeps, required: new Set(['email']) }),
    ).toBeUndefined();
    expect(valuesRefused(details, row, { fieldOf: keeps, keep: 'Email' })).toBeUndefined();
  });

  it('leaves out the value a restricted picklist refuses, beside such an address or alone, but in a field required', () => {
    const list = refused('INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST', 'Badge__c');
    const both = [...refused('INVALID_EMAIL_ADDRESS', 'Email'), ...list];

    expect(valuesRefused(list, row, { fieldOf })).toMatchObject([
      { field: 'Badge__c', refusedBy: 'restricted-picklist' },
    ]);
    expect(valuesRefused(both, row, { fieldOf: keeps })?.map(({ field }) => field)).toEqual([
      'Email',
      'Badge__c',
    ]);
    for (const over of [{ required: new Set(['badge__c']) }, { keep: 'Badge__c' }]) {
      expect(valuesRefused(list, row, { fieldOf, ...over })).toBeUndefined();
    }
  });

  it('leaves out for a validation rule those made unreachable alone, and nothing for another refusal', () => {
    const rule = refused('FIELD_CUSTOM_VALIDATION_EXCEPTION', 'Email');

    expect(valuesRefused(rule, row, { fieldOf })).toMatchObject([{ field: 'Email' }]);
    expect(valuesRefused(rule, row, { fieldOf: keeps })).toBeUndefined();
    for (const other of [
      refused('FIELD_CUSTOM_VALIDATION_EXCEPTION', 'Badge__c'),
      [...refused('INVALID_EMAIL_ADDRESS', 'Email'), ...refused('REQUIRED_FIELD_MISSING', 'Name')],
      undefined,
    ]) {
      expect(valuesRefused(other, row, { fieldOf })).toBeUndefined();
    }
  });
});

describe('refusedForAValue', () => {
  it('knows an address taken for none and a value a list does not hold, and nothing else', () => {
    const of = (statusCode: string) => [{ statusCode, message: '', fields: [] }];

    expect(refusedForAValue(of('INVALID_EMAIL_ADDRESS'))).toBe(true);
    expect(refusedForAValue(of('INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST'))).toBe(true);
    expect(refusedForAValue(of('FIELD_CUSTOM_VALIDATION_EXCEPTION'))).toBe(false);
    expect(refusedForAValue(undefined)).toBe(false);
  });
});
