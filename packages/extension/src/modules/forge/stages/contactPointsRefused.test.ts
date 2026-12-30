import { describe, expect, it } from 'vitest';
import type { UnreachableField } from './contactPointForms.js';
import { contactPointsRefused } from './contactPointsRefused.js';

/** The one field the write made unreachable. */
const fieldOf = (field: string): UnreachableField | undefined =>
  field.toLowerCase() === 'email' ? { kind: 'email', maxLength: 80 } : undefined;

describe('contactPointsRefused — a write that leaves out nothing but contact points', () => {
  const refused = (statusCode: string, ...fields: string[]) => [
    { statusCode, message: 'as the org says it', fields },
  ];
  const row = { LastName: 'Doe', Email: 'someone@expressl&t.net', Badge__c: 'B1' };
  const keeps = (): undefined => undefined;

  it('leaves out an address the target takes for none, made unreachable or kept as read', () => {
    for (const of of [fieldOf, keeps]) {
      expect(
        contactPointsRefused(refused('INVALID_EMAIL_ADDRESS', 'Email'), row, { fieldOf: of }),
      ).toMatchObject([{ field: 'Email', refusedBy: 'invalid-email' }]);
    }
  });

  it('never leaves out one the target requires, nor the field an upsert matches by', () => {
    const details = refused('INVALID_EMAIL_ADDRESS', 'Email');

    expect(
      contactPointsRefused(details, row, { fieldOf: keeps, required: new Set(['email']) }),
    ).toBeUndefined();
    expect(contactPointsRefused(details, row, { fieldOf: keeps, keep: 'Email' })).toBeUndefined();
  });

  it('leaves out for a validation rule those made unreachable alone, and nothing for another refusal', () => {
    const rule = refused('FIELD_CUSTOM_VALIDATION_EXCEPTION', 'Email');

    expect(contactPointsRefused(rule, row, { fieldOf })).toMatchObject([{ field: 'Email' }]);
    expect(contactPointsRefused(rule, row, { fieldOf: keeps })).toBeUndefined();
    for (const other of [
      refused('FIELD_CUSTOM_VALIDATION_EXCEPTION', 'Badge__c'),
      refused('INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST', 'Badge__c'),
      [...refused('INVALID_EMAIL_ADDRESS', 'Email'), ...refused('REQUIRED_FIELD_MISSING', 'Name')],
      undefined,
    ]) {
      expect(contactPointsRefused(other, row, { fieldOf })).toBeUndefined();
    }
  });
});
