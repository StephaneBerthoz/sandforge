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
    ['Total', 'our Total does not match'],
    ['Total', 'le Total est faux'],
    ['Total', 'Facture Total 4417,50'],
    ['Total', 'Facture Total 4417 EUR'],
    ['Total', 'Invoice Total 4417'],
    ['Total', 'Total des heures'],
    ['Total', 'Total: 45'],
    ['Next', 'the Next meeting'],
    ['Next', 'Next to the door'],
    ['Next', 'Next delivery on Friday'],
    ['Free', 'the Free trial'],
    ['Box', 'Box 12'],
    ['Case', 'SELECT Id FROM Case'],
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
    // What a company has, after an article or whose it is.
    ['Apple', 'An Apple employee called about the refund'],
    ['Apple', 'the Apple headquarters in Cupertino'],
    ['Apple', 'Our Apple contact left'],
    ['Orange', 'The Orange technician came'],
    ['Orange', 'notre Orange Livebox'],
    ['Total', 'the Total refinery called us'],
    ['Total', 'the Total is closed on Sundays'],
    ['Total', 'new Total employee'],
    ['Total', 'the Total sales team'],
    ['Shell', 'the Shell buyer'],
    ['Boots', 'the Boots pharmacy in Leeds'],
    ['Next', 'the Next headquarters'],
    ['Next', 'Next in Leeds'],
    ['Next', 'Next employee of the month'],
    ['Target', 'their Target store'],
    ['Free', 'the Free technician'],
    ['Free', 'Free fibre en panne'],
    ['Box', 'the Box employee'],
    // A number after a document, and one that is no amount.
    ['Total', 'Facture Total 4417'],
    ['Total', 'Contrat Total 45 sites'],
    ['Total', 'Contrat Total - 45 sites'],
    ['Box', 'Contrat Box 45 sites'],
    ['Shell', 'Shell: 45 sites'],
    ['Shell', 'Shell: 45 000 EUR'],
    // A town, an answer, what the company makes.
    ['Total', 'Total de Lyon'],
    ['Total', 'Total du Havre'],
    ['Apple', 'Apple: yes, they agree'],
    ['Apple', 'Product: Apple'],
    ['Next', 'Follow up Next on Monday'],
    ['Free', 'Renewal for Free'],
    ['Box', 'Please phone Box about it'],
    ['Box', 'Box no longer answers'],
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
