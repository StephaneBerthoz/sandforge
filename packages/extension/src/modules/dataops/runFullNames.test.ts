import { describe, expect, it } from 'vitest';

import { realDescribe } from '../../test/realDescribes.js';
import {
  RunFullNames,
  fieldsSomeoneWrites,
  fullNameOf,
  keptFullNames,
  nameKeyOf,
} from './runFullNames.js';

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

describe('RunFullNames.takeFrom', () => {
  it('takes a record’s full name when both its names are masked, and each name whole, and says its own', () => {
    const names = new RunFullNames();
    const own = names.takeFrom(
      'Case',
      { firstname: 'Jeanne', LastName: 'Martinez', SuppliedName: 'Ama Mensah', Title: 'Ana Ruiz' },
      ['FirstName', 'LastName', 'SuppliedName'],
    );

    expect(own).toBe('jeanne martinez');
    expect(names.size).toBe(2);
    // A field the masking did not anonymize gives no name.
    expect(names.foundIn('Ana Ruiz').size).toBe(0);
    // The record's own name is the one its own verification looks for.
    expect(names.holdsAnotherThan('Jeanne Martinez called', own)).toBe(false);
    expect(names.holdsAnotherThan('Jeanne Martinez and Ama Mensah', own)).toBe(true);
    // A first name alone masked gives none.
    expect(
      new RunFullNames().takeFrom('Contact', { FirstName: 'Jeanne', LastName: 'M' }, ['FirstName']),
    ).toBe(undefined);
  });

  it("takes each whole name the product recognizes, an admin's among them, and no company's", () => {
    const names = new RunFullNames();
    names.takeFrom(
      'Contact',
      {
        Spouse_Name__c: 'Ama Mensah',
        Nom_du_garant__c: 'Paul Okafor',
        Employer_Name__c: 'Vale Marine',
      },
      ['Spouse_Name__c', 'Nom_du_garant__c', 'Employer_Name__c'],
    );
    names.takeFrom('MessagingEndUser', { Name: 'Robin Hale' }, ['Name']);
    names.takeFrom('Quote', { BillingName: 'Quenneville Marine' }, ['BillingName']);

    expect(names.size).toBe(3);
    expect([...names.foundIn('Ama Mensah, Paul Okafor and Robin Hale of Vale Marine')]).toEqual([
      'ama mensah',
      'paul okafor',
      'robin hale',
    ]);
  });
});

describe('RunFullNames.holdsAnotherThan', () => {
  it('sets aside the copy’s own pseudonym, a name of the run drawn from the same names', () => {
    const names = new RunFullNames();
    names.add(fullNameOf('Robin', 'Hale'));
    names.add(fullNameOf('Jeanne', 'Martinez'));
    const pseudonym = fullNameOf('Robin', 'Hale');

    expect(names.holdsAnotherThan('Robin Hale', undefined, pseudonym)).toBe(false);
    expect(
      names.holdsAnotherThan('Robin Hale, for Jeanne Martinez', 'jeanne martinez', pseudonym),
    ).toBe(false);
    expect(names.holdsAnotherThan('Robin Hale, for Jeanne Martinez', undefined, pseudonym)).toBe(
      true,
    );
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
});

describe('keptFullNames', () => {
  it('reads the names of every part the masking kept, an object no rule names by its kept columns', async () => {
    const kept: Record<string, Array<Record<string, unknown>>> = {
      'snap-contact': [
        { Id: '003000000000001AAA', FirstName: 'Jeanne', LastName: 'Martinez' },
        { Id: '003000000000002AAA', FirstName: 'Paul', LastName: 'Okafor' },
      ],
      'snap-case': [{ Id: '500000000000001AAA', SuppliedName: 'Ama Mensah' }],
    };
    const asked: number[] = [];
    const names = await keptFullNames(
      async (snapshotId, _object, size) => {
        asked.push(size);
        const rows = kept[snapshotId];
        if (!rows) return null;
        return {
          async *[Symbol.asyncIterator]() {
            for (let at = 0; at < rows.length; at += 1) yield rows.slice(at, at + 1);
          },
        };
      },
      [
        { objectApiName: 'Contact', snapshotId: 'snap-contact' },
        { objectApiName: 'Case', snapshotId: 'snap-case' },
        { objectApiName: 'Lead', snapshotId: 'snap-gone' },
      ],
      (object) => (object === 'Contact' ? ['FirstName', 'LastName'] : []),
    );

    expect([...names.foundIn('Paul Okafor wrote for Ama Mensah; Jeanne Martinez too')]).toEqual([
      'paul okafor',
      'ama mensah',
      'jeanne martinez',
    ]);
    expect(asked).toEqual([200, 200, 200]);
  });
});
