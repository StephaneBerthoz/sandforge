import { describe, expect, it } from 'vitest';

import { ADDRESSES_ON_A_CONTACT, ADDRESS_OBJECTS } from './addressFields.js';

describe('the table of addresses', () => {
  it('names each field once on its object, those taken among them', () => {
    for (const { object, says, fields, taken } of [...ADDRESS_OBJECTS, ...ADDRESSES_ON_A_CONTACT]) {
      const names = fields.map(({ name }) => name);
      expect(new Set(names).size, `${object}: ${says}`).toBe(names.length);
      expect(names, `${object}: ${says}`).toEqual(expect.arrayContaining(taken));
    }
  });

  it('holds about as many fields that keep their value as fields that are replaced', () => {
    const all = ADDRESS_OBJECTS.flatMap(({ fields }) => fields).length;
    const taken = ADDRESS_OBJECTS.flatMap((object) => object.taken).length;
    expect(all - taken).toBeGreaterThan(taken * 0.8);
  });

  it('gives a text the characters and a number the digits it is written with', () => {
    const [german] = ADDRESS_OBJECTS;
    expect(german?.fields).toContainEqual({ name: 'PLZ__c', type: 'string', length: 10 });
    expect(german?.fields).toContainEqual({
      name: 'Postleitzahl__c',
      type: 'double',
      precision: 5,
      scale: 0,
    });
    expect(german?.fields).toContainEqual({ name: 'Rechnungsadresse__c', type: 'textarea' });
  });
});
