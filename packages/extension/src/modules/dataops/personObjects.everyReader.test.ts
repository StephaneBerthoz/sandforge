import { describe, expect, it } from 'vitest';

import {
  READERS_OF_EVERYTHING,
  READERS_OF_STANDARD,
  type ReadField,
} from '../../test/everyReader.js';
import { ANYTHING_ELSE, NAME, PEOPLE_BY_THEIR_FIELDS } from '../../test/personObjects.js';

/**
 * The `Name` of a `Patient__c` is the person's own, and it went as the source
 * held it in every module when no contact of the run bore it: it was read as
 * any text of one line. Each object of an admin's that is a person by its own
 * fields is held to the same answer everywhere, and so is each that is not.
 */

/** An erasure is asked for one record, and overwrites its name whatever the object is. */
const apart = (readers: typeof READERS_OF_EVERYTHING) =>
  Object.entries(readers).filter(([name]) => name !== 'an erasure');

const fieldsOf = (fields: readonly ReadField[]): ReadField[] => [NAME, ...fields];

describe('the name of a record that is someone, on an object an admin added', () => {
  it.each(apart(READERS_OF_EVERYTHING))('is replaced by %s', async (_, read) => {
    for (const { object, fields } of PEOPLE_BY_THEIR_FIELDS) {
      expect(await read(object, fieldsOf(fields)), object).toContain('Name');
    }
  });

  it.each(apart(READERS_OF_EVERYTHING))(
    'is left by %s where the records are no people',
    async (_, read) => {
      for (const { object, fields } of ANYTHING_ELSE) {
        expect(await read(object, fieldsOf(fields)), object).not.toContain('Name');
      }
    },
  );

  it.each(apart(READERS_OF_STANDARD))('is left in the mode standard by %s', async (_, read) => {
    for (const { object, fields } of PEOPLE_BY_THEIR_FIELDS) {
      expect(await read(object, fieldsOf(fields)), object).not.toContain('Name');
    }
  });

  it.each(Object.entries(READERS_OF_EVERYTHING))(
    'is read by %s whatever the order of the fields',
    async (_, read) => {
      for (const { object, fields } of PEOPLE_BY_THEIR_FIELDS.slice(0, 6)) {
        expect(await read(object, [...fields, NAME]), object).toContain('Name');
      }
    },
  );
});
