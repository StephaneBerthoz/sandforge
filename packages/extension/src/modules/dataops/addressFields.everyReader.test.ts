import { describe, expect, it } from 'vitest';

import {
  ADDRESSES_ON_A_CONTACT,
  ADDRESS_OBJECTS,
  type AddressObject,
} from '../../test/addressFields.js';
import { READERS_OF_EVERYTHING } from '../../test/everyReader.js';
import { everythingKindOf, fieldsBeside } from './everyPersonalField.js';

/**
 * An address named in Spanish, Portuguese, German, Italian, Dutch or Japanese
 * went as the source held it in every module, while the same one in English
 * was replaced. Each object holds as many names that only look like one.
 */

const OBJECTS: readonly AddressObject[] = [...ADDRESS_OBJECTS, ...ADDRESSES_ON_A_CONTACT];

/** The fields of the table another rule takes, an email address's by its name. */
const TAKEN_OTHERWISE = /E_?mail/i;

describe('an address named in another language', () => {
  it.each(OBJECTS.map((o) => [`${o.object}: ${o.says}`, o] as const))(
    '%s',
    (_, { object, fields, taken }) => {
      const beside = fieldsBeside(object, fields);
      const read = fields.filter((field) => everythingKindOf(object, field, beside) === 'address');
      expect(read.map(({ name }) => name)).toEqual(taken);
    },
  );

  it.each(Object.entries(READERS_OF_EVERYTHING))(
    'is replaced by %s, and what only looks like one keeps its value',
    async (_, reader) => {
      for (const { object, fields, taken, says } of OBJECTS) {
        const names = (await reader(object, fields)).filter((name) => !TAKEN_OTHERWISE.test(name));
        expect([...names].sort(), `${object}: ${says}`).toEqual([...taken].sort());
      }
    },
  );
});
