import { describe, expect, it } from 'vitest';
import { asItsCompany, saysACompanysWord } from './companyWord.js';

const says = (name: string, text: string): boolean => {
  const start = text.indexOf(name);
  return saysACompanysWord(text, start, start + name.length);
};

describe('saysACompanysWord', () => {
  it.each([
    ['Total', 'Total: 12 500 EUR'],
    ['Total', 'Total 45'],
    ['Total', 'Grand Total'],
    ['Total', 'the Total is wrong'],
    ['Next', 'Next step: call'],
    ['Next', 'Next week'],
    ['Box', 'PO Box 123'],
    ['Box', 'P.O. Box 123'],
    ['Free', 'Free shipping'],
    ['Free', 'Feel Free to call'],
    ['Black Box', 'the Black Box of the plane'],
    ['Orange', 'Colour: Orange'],
  ])('reads the word %s in "%s"', (name, text) => expect(says(name, text)).toBe(true));

  it.each([
    ['Total', 'chez Total'],
    ['Total', 'Client: Total'],
    ['Total', 'Total called'],
    ['Total', 'Total - renewal'],
    ['Total', 'Devis Total 2027'],
    ['Next', 'order of Next'],
    ['Next', 'Next called back'],
    ['Box', 'meeting at Box'],
    ['Box', 'Account: Box 12'],
    ['Free', 'client Free'],
    ['Free', 'Free a rappelé'],
    ['Free', 'compte Free 0612345678'],
    ['Black Box', 'the Black Box account'],
    ['Le Monde', 'abonnement Le Monde'],
  ])('reads the company %s in "%s"', (name, text) => expect(says(name, text)).toBe(false));
});

describe('asItsCompany', () => {
  const total = { field: 'Name', original: 'Total', masked: 'Nova Industries' };

  it('reads the name of a record that is a word as it is written alone', () => {
    expect(asItsCompany(total, false)).toEqual({ ...total, asWritten: true });
    const lead = { ...total, field: 'Company' };
    expect(asItsCompany(lead, true)).toEqual({ ...lead, asWritten: true });
  });

  it('leaves as it is a name of its own, that of a person, and any other value', () => {
    for (const value of [
      { ...total, original: 'Quorvath Reliures' },
      { ...total, whole: true as const },
      { ...total, field: 'BillingCity' },
    ]) {
      expect(asItsCompany(value, false)).toBe(value);
    }
    expect(asItsCompany(total, true)).toBe(total);
  });
});
