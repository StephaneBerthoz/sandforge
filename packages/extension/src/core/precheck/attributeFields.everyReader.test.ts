import { describe, expect, it } from 'vitest';

import {
  ATTRIBUTE_OBJECTS,
  fieldsOfAttributes,
  inEnglish,
  labelsOfAttributes,
  type AttributeObject,
} from '../../test/attributeFields.js';
import { READERS_OF_EVERYTHING, READERS_OF_STANDARD } from '../../test/everyReader.js';
import { PIIDetector } from './PIIDetector.js';

/**
 * What someone is, named in Spanish, Portuguese, German, Italian, Dutch or
 * Japanese, went as the source held it in every module, while the same field
 * in English or in French was replaced. Each object holds as many names that
 * only look like one.
 */

type Read = (typeof READERS_OF_STANDARD)[string];

/** The names a reader is to take of an object: the person's, and each field it takes in English. */
async function toTake(object: AttributeObject, read: Read): Promise<string[]> {
  const taken = object.person ? [object.person] : [];
  for (const [name, english] of inEnglish(object)) {
    const [inThisType] = await read('Contact', [english], true);
    if (inThisType !== undefined) taken.push(name);
    else expect(english.type, `${name}, not taken in English`).not.toBe('string');
  }
  return taken.sort();
}

const READERS = [
  ...Object.entries(READERS_OF_STANDARD).map(([name, read]) => [`${name}, standard`, read]),
  ...Object.entries(READERS_OF_EVERYTHING).map(([name, read]) => [`${name}, everything`, read]),
] as Array<[string, Read]>;

describe('what someone is, named in another language', () => {
  it.each(ATTRIBUTE_OBJECTS.map((o) => [`${o.object}: ${o.says}`, o] as const))(
    '%s: each for what it says',
    (_, object) => {
      const fields = fieldsOfAttributes(object).map(({ name, type }) => ({
        apiName: name,
        label: name,
        type,
      }));
      const { piiFields } = new PIIDetector().detectPII(object.object, fields);
      const labels = Object.fromEntries(
        piiFields
          .filter(({ fieldApiName }) => fieldApiName !== object.person)
          .map(({ fieldApiName, pattern }) => [fieldApiName, pattern]),
      );
      expect(labels).toEqual(labelsOfAttributes(object));
    },
  );

  it.each(READERS)(
    'is taken by %s as it is in English, and what only looks like it keeps its value',
    async (_, reader) => {
      for (const object of ATTRIBUTE_OBJECTS) {
        const names = await reader(object.object, fieldsOfAttributes(object), true);
        expect([...names].sort(), `${object.object}: ${object.says}`).toEqual(
          await toTake(object, reader),
        );
      }
    },
  );

  it('is read by its label where its API name says nothing', () => {
    const { piiFields } = new PIIDetector().detectPII('Contact', [
      { apiName: 'LastName', label: 'Apellidos', type: 'string' },
      { apiName: 'Campo_12__c', label: 'Género', type: 'picklist' },
      { apiName: 'Campo_13__c', label: 'Staatsangehörigkeit', type: 'string' },
      { apiName: 'Campo_14__c', label: 'Género musical', type: 'picklist' },
    ]);
    expect(piiFields.map(({ fieldApiName }) => fieldApiName)).toEqual([
      'LastName',
      'Campo_13__c',
      'Campo_12__c',
    ]);
  });

  it('is never read on a key a write may match on', () => {
    const { piiFields } = new PIIDetector().detectPII('Contact', [
      { apiName: 'LastName', label: 'LastName', type: 'string' },
      { apiName: 'Nacionalidad__c', label: 'Nacionalidad', type: 'string', externalId: true },
      { apiName: 'Genero__c', label: 'Genero', type: 'string', unique: true },
    ]);
    expect(piiFields.map(({ fieldApiName }) => fieldApiName)).toEqual(['LastName']);
  });
});
