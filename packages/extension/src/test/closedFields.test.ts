import { describe, expect, it } from 'vitest';

import { closedToUser } from '../core/metadata/CrudFlsGuard.js';
import { CLOSED_TO_ALL, describedAccess } from './closedFields.js';

describe('CLOSED_TO_ALL', () => {
  it.each(Object.entries(CLOSED_TO_ALL))(
    'names fields of %s that the real describe lets no one set',
    (object, names) => {
      for (const field of describedAccess(object, names)) {
        expect(field, field.name).toMatchObject({ createable: false, updateable: false });
        expect(closedToUser(field), field.name).toBe(true);
      }
    },
  );
});

describe('describedAccess', () => {
  it('describes every field of an object when none is named, the audit fields as open to no permission', () => {
    const fields = describedAccess('Case');
    const of = (name: string) => fields.find((field) => field.name === name);
    expect(of('Subject')).toEqual({
      name: 'Subject',
      type: 'string',
      createable: true,
      updateable: true,
      permissionable: true,
    });
    expect(of('CreatedDate')?.permissionable).toBe(false);
    expect(of('ClosedDate')?.permissionable).toBe(true);
    expect(fields.filter(closedToUser).map((field) => field.name)).toEqual(['ClosedDate']);
  });

  it('refuses a field or an object the describes do not hold', () => {
    expect(() => describedAccess('Case', ['Nope'])).toThrow('Case.Nope is not in the describes.');
    expect(() => describedAccess('Nope__c')).toThrow('Nope__c is not in the describes.');
  });
});
