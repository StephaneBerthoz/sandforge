import { describe, it, expect } from 'vitest';

import { CompaniesOfTheRun } from './companiesOfTheRun.js';

const ACCOUNT = '001S00000000001AAA';
const PARENT = '001S00000000002AAA';
const CASE = '500S00000000001AAA';
const COMMENT = '00aS00000000001AAA';
const COPY = '500T00000000001AAA';

const keyOf = (id: string): string => id.slice(0, 15);

/** The companies of a run, its case tied to them. */
function companies(...names: string[]): CompaniesOfTheRun {
  const run = new CompaniesOfTheRun(keyOf);
  const ids = [ACCOUNT, PARENT];
  run.take(
    'Account',
    names.map((Name, at) => ({ Id: ids[at], Name })),
    'Name',
  );
  run.tie([
    { target: '001T00000000001AAA', row: { Id: ACCOUNT, ParentId: PARENT } },
    { target: '001T00000000002AAA', row: { Id: PARENT } },
  ]);
  run.tie([{ target: COPY, row: { Id: CASE, AccountId: ACCOUNT } }]);
  return run;
}

describe('CompaniesOfTheRun', () => {
  it.each([
    ['Lumiere Fictive SAS a signé', true],
    ['LUMIERE FICTIVE SAS a signé', true],
    ['Lumiere Fictive a signé', true],
    ['Lumiere Fictive S.A.S.U. a signé', true],
    ['Soci&eacute;t&eacute; Lumi&egrave;re Fictive SAS', true],
    ['=?UTF-8?Q?Lumiere_Fictive_SAS?=', true],
    ['une lumiere fictive', false],
    ['Lumiere Fictivement', false],
    ['https://files.example/Lumiere-Fictive/42', false],
    ['Lumiere.Fictive@lumiere.example', false],
  ])('tells whether a text names the company of its record: %s', (text, left) => {
    expect(companies('Lumiere Fictive SAS').leftIn(COPY, text, text)).toBe(left);
  });

  it.each([
    ['Orange SA', 'an orange box, Orange box'],
    ['Total SE', 'Total 1 200 EUR'],
    ['Air SAS', 'Air filter'],
  ])('counts no word the run leaves on purpose where the company is %s', (name, text) => {
    expect(companies(name).leftIn(COPY, text, text)).toBe(false);
    expect(companies(name).leftIn(COPY, `${text}, ${name}`, `${text}, ${name}`)).toBe(true);
  });

  it.each([
    ['Apple', 'An Apple employee called about the refund', 'an apple a day'],
    ['Orange', 'The Orange technician came', 'Colour: Orange'],
    ['Total', 'the Total refinery called us', 'the Total is wrong'],
    ['Total', 'Facture Total 4417', 'Total: 4417 EUR'],
    ['Boots', 'the Boots pharmacy in Leeds', 'a pair of boots'],
    ['Next', 'the Next headquarters', 'the Next meeting'],
  ])('counts %s where it is the company, and not where it is the word', (name, left, word) => {
    expect(companies(name).leftIn(COPY, left, left)).toBe(true);
    expect(companies(name).leftIn(COPY, word, word)).toBe(false);
  });

  it('looks for it through the record a record points at, and in none tied to no company', () => {
    const run = companies('Lumiere Fictive SAS');
    const [through, untied] = ['00aT00000000001AAA', '00aT00000000002AAA'];
    run.tie([
      { target: through, row: { Id: COMMENT, ParentId: CASE } },
      { target: untied, row: { Id: '00aS00000000002AAA', ParentId: null } },
    ]);
    const text = 'Lumiere Fictive called';
    expect(run.leftIn(through, text, text)).toBe(true);
    expect(run.leftIn(untied, text, text)).toBe(false);
  });

  it('counts no name a copy of the run holds, asked once it is read when the source did not hold it there', () => {
    const run = companies('Sunrise Inc', 'Evergreen Inc');
    // Tied to both, as a record that points at each.
    run.tie([{ target: COPY, row: { Id: CASE, AccountId: ACCOUNT, Payer__c: PARENT } }]);
    const later = run.leftIn(COPY, 'Evergreen Group order', 'Sunrise Inc order') as () => boolean;
    const real = run.leftIn(COPY, 'Evergreen Inc order', 'Sunrise Inc order') as () => boolean;
    expect(later()).toBe(true);
    expect(run.leftIn(COPY, 'Evergreen Group order', 'Evergreen Inc order')).toBe(true);

    run.tie([{ target: '001T00000000002AAA', row: { Id: PARENT } }]);
    run.written('001T00000000002AAA', 'Evergreen Group');
    expect(later()).toBe(false);
    expect(real()).toBe(true);
    run.tie([{ target: COPY, row: { Id: CASE, AccountId: ACCOUNT, Payer__c: PARENT } }]);
    expect(run.leftIn(COPY, 'Evergreen Group order', 'Evergreen Inc order')).toBe(false);
    expect(run.leftIn(COPY, 'Evergreen Inc order', 'Evergreen Inc order')).toBe(true);
  });

  describe('of an account the run did not copy', () => {
    const tiedToOne = (Name: string): CompaniesOfTheRun => {
      const run = new CompaniesOfTheRun(keyOf);
      run.takeOutside([{ Id: ACCOUNT, Name }]);
      run.tie([{ target: COPY, row: { Id: CASE, AccountId: ACCOUNT } }]);
      return run;
    };

    it.each([
      ['Lumiere Fictive SAS', 'Lumiere Fictive a signé', 'Lumiere Fictive a signé', true],
      ['Lumiere Fictive SAS', 'Global Tech a signé', 'Lumiere Fictive SAS a signé', false],
      // What the run wrote may begin as the one it stands for.
      ['Evergreen Inc', 'Evergreen Co a signé', 'Evergreen Inc a signé', false],
      ['Evergreen Inc', 'Evergreen a signé', 'Evergreen a signé', true],
      // A source anonymized before: the run writes no company its own name.
      ['Evergreen Co', 'Evergreen Co a signé', 'Evergreen Co a signé', true],
    ])('%s: %s', (name, text, held, left) => {
      expect(tiedToOne(name).leftIn(COPY, text, held)).toBe(left);
    });
  });

  it('takes no person account for a company', () => {
    const run = new CompaniesOfTheRun(keyOf);
    run.take('Account', [{ Id: ACCOUNT, Name: 'Marie Dupont', LastName: 'Dupont' }], 'Name');
    run.tie([{ target: COPY, row: { Id: CASE, AccountId: ACCOUNT } }]);
    expect(run.leftIn(COPY, 'Marie Dupont called', 'Marie Dupont called')).toBe(false);
  });
});
