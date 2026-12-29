import { describe, expect, it } from 'vitest';
import {
  keyForKind,
  keylessKindNote,
  keylessKindReason,
  kindWithoutField,
} from './accountKindKey.js';

describe('the kind of account that leaves a row without a field of its key', () => {
  it.each<[string, string, string, Record<string, unknown>, 'person' | 'business' | undefined]>([
    [
      'a person account goes without its Name',
      'Account',
      'Name',
      { LastName: 'Doe', FirstName: null },
      'person',
    ],
    [
      'a business account goes without the email of a person',
      'Account',
      'PersonEmail',
      { Name: 'Acme' },
      'business',
    ],
    [
      'a business account goes without a custom field of a person',
      'Account',
      'Tier__pc',
      { Name: 'Acme' },
      'business',
    ],
    [
      'a person account whose email is empty holds the field: its source can be given one',
      'Account',
      'PersonEmail',
      { LastName: 'Doe', PersonEmail: null },
      undefined,
    ],
    [
      'a person account sent without a field of its own is not taken for a business one',
      'Account',
      'PersonEmail',
      { LastName: 'Doe' },
      undefined,
    ],
    [
      'a field both kinds hold is empty for neither',
      'Account',
      'AccountNumber',
      { LastName: 'Doe' },
      undefined,
    ],
    ['another object has no kinds', 'Contact', 'Name', { LastName: 'Doe' }, undefined],
  ])('%s', (_case, objectApiName, field, row, kind) => {
    expect(kindWithoutField(objectApiName, field, row)).toBe(kind);
  });

  it('names the key that finds each kind, and the filter that reads it alone', () => {
    expect(keyForKind('person')).toContain('IsPersonAccount = true');
    expect(keyForKind('person')).toContain('PersonEmail, or on LastName and FirstName');
    expect(keyForKind('business')).toContain('IsPersonAccount = false and matched on Name');
    for (const kind of ['person', 'business'] as const) {
      expect(keyForKind(kind)).toContain('External ID');
      expect(keylessKindNote(kind, 2, 'Name')).toContain(keyForKind(kind));
      expect(keylessKindReason(kind)).toContain('person account');
    }
  });
});
