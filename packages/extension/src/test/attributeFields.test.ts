import { describe, expect, it } from 'vitest';

import {
  ATTRIBUTE_OBJECTS,
  fieldsOfAttributes,
  inEnglish,
  labelsOfAttributes,
} from './attributeFields.js';

describe('the table of what someone is', () => {
  it('names each field once on its object', () => {
    for (const object of ATTRIBUTE_OBJECTS) {
      const names = fieldsOfAttributes(object).map(({ name }) => name);
      expect(new Set(names).size, `${object.object}: ${object.says}`).toBe(names.length);
    }
  });

  it('holds as many fields that keep their value as fields that are replaced', () => {
    const taken = ATTRIBUTE_OBJECTS.flatMap((object) => Object.keys(object.taken)).length;
    const left = ATTRIBUTE_OBJECTS.flatMap((object) => object.left).length;
    expect(left).toBeGreaterThanOrEqual(taken);
  });

  it('gives the type written after a name, and a text without one', () => {
    const [spanish] = ATTRIBUTE_OBJECTS;
    const fields = fieldsOfAttributes(spanish!);
    expect(fields[0]).toEqual({ name: 'Apellido__c', type: 'string', length: 80 });
    expect(fields).toContainEqual({ name: 'Tiene_Discapacidad__c', type: 'boolean' });
    expect(labelsOfAttributes(spanish!).Tiene_Discapacidad__c).toBe('disability');
  });

  it('names the same field in English, of the same type', () => {
    const [spanish] = ATTRIBUTE_OBJECTS;
    expect(inEnglish(spanish!).get('Tiene_Discapacidad__c')).toEqual({
      name: 'Disability__c',
      type: 'boolean',
    });
    for (const object of ATTRIBUTE_OBJECTS) {
      for (const { name } of inEnglish(object).values()) expect(name).toMatch(/__c$/);
    }
  });
});
