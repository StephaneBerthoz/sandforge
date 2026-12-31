import { describe, expect, it } from 'vitest';

import { TEXTS_THAT_GO } from '../../test/numbersInTexts.js';
import { ErasedPeople, type ErasedRecord, type TextRead } from './erasedPeople.js';
import type { RuleOnItsField } from './fieldTakes.js';

/** The people of an erasure, as a text that names them is read. */

const ROBERT = '003000000000001AAA';

/** Two accounts of the bank of the examples, the second with another key. */
const IBAN = 'FR14 2004 1010 0505 0001 3M02 606';
const OTHER_IBAN = 'FR76 3000 6000 0112 3456 7890 189';

const rule = (fieldApiName: string, type = 'string'): RuleOnItsField =>
  ({ objectApiName: 'Contact', fieldApiName, rule: 'fakeName', takes: { type } }) as never;

const robert = (more: object = {}, masked?: object): ErasedRecord => {
  const record = {
    Id: ROBERT,
    FirstName: 'Robert',
    LastName: 'Kessler',
    Phone: '(212) 555-0147',
    MailingStreet: '14 Hollow Lane',
    MailingCity: 'Reading',
    ...more,
  };
  return {
    record,
    ...(masked ? { masked: { ...record, ...masked } } : {}),
    rules: Object.keys(record)
      .filter((name) => name !== 'Id')
      .map((name) => rule(name, name === 'Birthdate' ? 'date' : 'string')),
  };
};

const description = (more: Partial<TextRead> = {}): TextRead => ({
  objectApiName: 'Contact',
  field: { name: 'Description', type: 'textarea', length: 32_000 },
  hangs: false,
  ...more,
});

const people = (...records: ErasedRecord[]) => new ErasedPeople(records, 'a-key');

describe('ErasedPeople', () => {
  it('writes what is made up for them over their names, and nothing over the rest', () => {
    const made = people(robert({}, { FirstName: 'Ada', LastName: 'Marlow' }));
    expect(made.outOf('Robert Kessler wants a refund by June.', description())).toEqual({
      text: 'Ada Marlow wants a refund by June.',
      unsure: false,
      cut: false,
      others: false,
    });
  });

  it('takes out what a delete leaves nothing for', () => {
    const { text } = people(robert()).outOf('Robert Kessler, (212) 555-0147', description());
    expect(text).toMatch(/^\[REDACTED\], /);
    expect(text).not.toContain('555-0147');
  });

  it('looks for the day they were born, in figures and in the words of six languages', () => {
    const theirs = people(robert({ Birthdate: '1984-03-07' }));
    for (const said of [
      '1984-03-07',
      '07/03/1984',
      '3/7/1984',
      '7.3.84',
      'March 7, 1984',
      '7 mars 1984',
      '7. März 1984',
      '7 de marzo de 1984',
      '7 de março de 1984',
      '1984年3月7日',
    ]) {
      expect(theirs.outOf(`Born ${said}.`, description()).text).toBe('Born [REDACTED].');
    }
    for (const another of ['1985-03-07', '17/03/1984', '07/03/19845', 'March 8, 1984']) {
      expect(theirs.outOf(`Sent ${another}.`, description()).text).toBe(`Sent ${another}.`);
    }
  });

  it('looks for the number of their contract or identity as it was typed', () => {
    const theirs = people(robert({ Contract_Number__c: 'KC-20417-B' }));
    expect(theirs.outOf('See contract KC-20417-B.', description()).text).toBe(
      'See contract [REDACTED].',
    );
    expect(theirs.outOf('See contract KC-20418-B.', description()).text).toBe(
      'See contract KC-20418-B.',
    );
  });

  it('takes a town out of a text that hangs from theirs beside their street alone', () => {
    const theirs = people(robert());
    const hanging = description({ objectApiName: 'Case', hangs: true });
    expect(theirs.outOf('Reading group on Monday.', hanging).text).toBe('Reading group on Monday.');
    expect(theirs.outOf('Ship to 14 Hollow Lane, Reading.', hanging).text).not.toMatch(
      /Hollow|Reading/,
    );
  });

  describe('of a text with the address or the number of someone else', () => {
    const theirs = people(
      robert({ Email: 'rkessler@web.example', SSN__c: '219-45-6789', IBAN__c: IBAN }),
    );
    const inACase = description({ objectApiName: 'Case', hangs: true });
    const inASubject = description({
      objectApiName: 'Task',
      field: { name: 'Subject', type: 'combobox', length: 255 },
      hangs: true,
    });

    it.each([
      'Bill to accounts@buyer.example, quote sent by sales@vendor.example, tel 01 98 76 54 32',
      `Support desk: help@vendor.example, +1 212 555 0123. IBAN ${OTHER_IBAN}. Gateway 10.1.2.3`,
      'Ask Jane at jane@partner.example first',
      'SSN 219-45-6790, card 4111 1111 1111 1111, passport no. 12AB34567',
      '<p>Write to <a href="mailto:sales@vendor.example">sales@vendor.example</a></p>',
    ])('keeps one of another record that says nothing of them letter for letter: %s', (text) => {
      expect(theirs.outOf(text, inACase)).toMatchObject({ text, unsure: false });
      expect(theirs.outOf(text, inASubject)).toMatchObject({ text, unsure: false });
    });

    it('keeps so every number a masking of everything replaces, in a text and in a line', () => {
      const ottoline = people(robert({ FirstName: 'Ottoline', LastName: 'Brack', Phone: null }));
      const texts = Object.values(TEXTS_THAT_GO).flat();
      expect(texts.length).toBeGreaterThan(100);
      for (const { says } of texts) {
        expect(ottoline.outOf(says, inACase).text).toBe(says);
        expect(ottoline.outOf(says, inASubject).text).toBe(says);
      }
    });

    it('takes them alone out of one of another record, and says it holds others', () => {
      for (const where of [inACase, inASubject]) {
        expect(
          theirs.outOf(
            'Robert Kessler, +1 212 555 0147: bill accounts@buyer.example, +1 212 555 0123',
            where,
          ),
        ).toMatchObject({
          text: expect.stringMatching(
            /^\S+(?: \S+)?, \S+: bill accounts@buyer\.example, \+1 212 555 0123$/,
          ),
          others: true,
        });
      }
    });

    it.each([
      ['write to RKessler@web.example', 'their address'],
      ['write to rkessler (at) web.example', 'their address, disguised'],
      ['write to robert.kessler@work.example', 'an address made of their name'],
      ['write to rkessler@work.example', 'an address made of their login'],
      ['call +1 (212) 555-0147', 'their phone'],
      ['SSN 219456789', 'their number, typed in one'],
      ['RIB 20041 01005 0500013M026 06', 'their account, without its country'],
    ])('takes out %s: %s', (said) => {
      const { text, others } = theirs.outOf(`Please ${said}, thanks`, inACase);
      expect(text).toMatch(/^Please \S+(?: \S+)* \S+, thanks$/);
      expect(text).not.toContain(said.split(' ').slice(1).join(' '));
      expect(others).toBe(false);
    });

    it('takes the others too out of a text of their own that names them', () => {
      const { text, others } = theirs.outOf(
        'Kessler called from his new number (212) 555-0199, write to bob@new.example',
        description(),
      );
      expect(text).not.toMatch(/Kessler|0199|bob/);
      expect(others).toBe(false);
    });

    it('leaves one of their own that names nobody, and says it holds an address or a number', () => {
      const text = 'New number (212) 555-0199, or bob@new.example';
      expect(theirs.outOf(text, description())).toEqual({
        text,
        unsure: false,
        cut: false,
        others: true,
      });
    });
  });

  it('gives the texts of each record what was made up for that one', () => {
    const jane: ErasedRecord = {
      record: { Id: '003000000000002AAA', LastName: 'Kessler', FirstName: 'Jane' },
      masked: { Id: '003000000000002AAA', LastName: 'Orwell', FirstName: 'Mina' },
      rules: [rule('FirstName'), rule('LastName')],
    };
    const both = people(robert({}, { FirstName: 'Ada', LastName: 'Marlow' }), jane);
    expect(both.outOf('Mrs Kessler called.', description({ of: '003000000000002AAA' })).text).toBe(
      'Mrs Orwell called.',
    );
    expect(both.outOf('Mr Kessler called.', description({ of: ROBERT })).text).toBe(
      'Mr Marlow called.',
    );
  });

  it('is not sure of a word that is one of their names, and may be another', () => {
    const rose = people(robert({ FirstName: 'Rose', LastName: 'Kessler' }));
    const said = rose.outOf('Three dozen rose bushes.', description({ hangs: true }));
    expect(said).toMatchObject({ text: 'Three dozen rose bushes.', unsure: true, others: false });
  });

  it('holds a value typed alone that is theirs, and knows when nothing is theirs', () => {
    const theirs = people(robert());
    expect(theirs.holds('+1 212 555 0147')).toBe(true);
    expect(theirs.holds('+1 212 555 0148')).toBe(false);
    expect(theirs.empty).toBe(false);
    expect(people({ record: { Id: ROBERT }, rules: [] }).empty).toBe(true);
  });
});
