import { describe, expect, it } from 'vitest';

import { realDescribe } from '../../test/realDescribes.js';
import { RunFullNames, fieldsSomeoneWrites, fullNameOf, nameKeyOf } from './runFullNames.js';

describe('RunFullNames', () => {
  const names = new RunFullNames();
  names.add(fullNameOf('Jeanne', 'Martinez'));
  names.add(fullNameOf('Ana María', 'López García'));
  names.add(nameKeyOf('J. Okafor'));

  it('finds a full name of the run in a text, whatever its case and the spaces between its words', () => {
    expect([...names.foundIn('Spoke with JEANNE  martinez about the renewal.')]).toEqual([
      'jeanne martinez',
    ]);
    expect([...names.foundIn('Copy to Ana María López García, then to J. Okafor')]).toEqual([
      'ana maría lópez garcía',
      'j okafor',
    ]);
  });

  it('finds no name whose words are not whole, in order, or joined otherwise than by spaces', () => {
    for (const text of [
      'Jeannette Martinez',
      'Martinez, Jeanne',
      'Jeanne-Martinez',
      'Jeanne,Martinez',
      'Jeanne called',
      '',
    ]) {
      expect(names.foundIn(text).size, text).toBe(0);
    }
  });

  it('keeps no name of a single word, nor a value too long to be a name', () => {
    expect(nameKeyOf('Jeanne')).toBeUndefined();
    expect(nameKeyOf('one two three four five six seven')).toBeUndefined();
    expect(nameKeyOf('   ')).toBeUndefined();
    expect(fullNameOf('Jeanne', '')).toBeUndefined();
    expect(fullNameOf(null, 'Martinez')).toBeUndefined();
    const none = new RunFullNames();
    none.add(nameKeyOf('Jeanne'));
    expect(none.size).toBe(0);
    expect(none.foundIn('Jeanne Martinez').size).toBe(0);
  });
});

describe('fieldsSomeoneWrites', () => {
  it('leaves out a field nobody writes, the Name a real org composes of a contact’s names', () => {
    const contact = realDescribe('Contact');
    if (!contact) throw new Error('The catalogue holds no describe of Contact');
    const written = fieldsSomeoneWrites({
      fields: Object.entries(contact.fields).map(([name, [type, ...flags]]) => ({
        name,
        type,
        createable: flags.includes('create'),
        updateable: flags.includes('update'),
      })),
    });

    expect(written.has('name')).toBe(false);
    expect(written.has('title')).toBe(true);
    expect(written.has('firstname')).toBe(true);
    // A describe that does not say reads as written, as Forge reads one.
    expect(fieldsSomeoneWrites({ fields: [{ name: 'Title', type: 'string' }] }).has('title')).toBe(
      true,
    );
    expect(fieldsSomeoneWrites(null).size).toBe(0);
  });

  it('names a field of an admin’s own the connected user may only read, and none the org computes or numbers', () => {
    const readOnly = { type: 'string', createable: false, updateable: false };
    const written = fieldsSomeoneWrites({
      fields: [
        { ...readOnly, name: 'Known_As__c' },
        { ...readOnly, name: 'Known_As__pc' },
        { ...readOnly, name: 'Label__c', calculated: true },
        { ...readOnly, name: 'Number__c', autoNumber: true },
      ],
    });
    expect([...written]).toEqual(['known_as__c', 'known_as__pc']);
  });
});
