import { describe, expect, it } from 'vitest';
import {
  areLookedForTogether,
  isLookedForInALogin,
  loginsIn,
  writtenTogether,
} from './namesRunTogether.js';
import { RunNames } from './runNames.js';
import { redactShortText } from './shortTextRedaction.js';
import { redactText, type KnownValue } from './textRedaction.js';

const digest = (): string => 'a'.repeat(64);

const person = (first: string, last: string): KnownValue[] => [
  { original: first, masked: 'Grace', field: 'FirstName' },
  { original: last, masked: 'Ashfield', field: 'LastName' },
];

/** A text of the record of a person, as a run that anonymizes everything writes it, long and of one line. */
function ofTheRecord(text: string, known = person('Zélmirande', 'Quorvath')): string {
  const long = redactText(text, { known, digest, machines: true });
  expect(redactShortText(text, { known, digest })).toBe(long);
  return long;
}

/** The same, of a record that points at no one, where the run copies the person. */
function ofAnother(text: string, first = 'Astrid', last = 'Lindqvist'): string {
  const names = new RunNames();
  names.addPerson({ id: '003000000000009AAA', first, last }, () => ({
    first: 'Rory',
    last: "O'Hale",
  }));
  const around = names.around({ Id: '500000000000001AAA' });
  const long = redactText(text, { names: around, digest, machines: true });
  expect(redactShortText(text, { names: around, digest })).toBe(long);
  return long;
}

describe('the two names of a record run together', () => {
  it.each([
    ['ZelmirandeQuorvath', 'GraceAshfield'],
    ['ZélmirandeQuorvath', 'GraceAshfield'],
    ['zelmirandequorvath', 'graceashfield'],
    ['QUORVATHZELMIRANDE', 'ASHFIELDGRACE'],
    ['zelmirande.quorvath', 'Grace.Ashfield'],
    ['quorvath_zelmirande', 'Ashfield_Grace'],
    ['zelmirande-quorvath', 'Grace-Ashfield'],
    ['zelmirande quorvath', 'Grace Ashfield'],
    ['#ZelmirandeQuorvath', '#GraceAshfield'],
  ])('are theirs, in either order and any case: %s', (text, expected) => {
    expect(ofTheRecord(`Vu ${text} hier`)).toBe(`Vu ${expected} hier`);
  });

  it.each([
    ['a name of two words', 'Rose', 'Water', 'Une eau de rosewater, Rosewater'],
    ['a first name of three letters', 'Zoé', 'Quorvath', 'zoequorvath'],
    ['a last name of three letters', 'Zelmirande', 'Roy', 'zelmiranderoy'],
    ['a word that holds them and more', 'Zelmirande', 'Quorvath', 'zelmirandequorvaths'],
  ])('are left where they are %s', (_what, first, last, text) => {
    expect(ofTheRecord(text, person(first, last))).toBe(text);
  });

  it('are theirs in the order of a list, without their accents', () => {
    expect(ofTheRecord('Vu quorvath, zelmirande')).toBe('Vu Ashfield, Grace');
  });

  it('leaves the word another name reads as with other accents, but beside theirs', () => {
    const known = person('René', 'Côté');
    expect(ofTheRecord('la cote a monté', known)).toBe('la cote a monté');
    expect(ofTheRecord('vu rene cote', known)).toBe('vu Grace Ashfield');
  });
});

describe('the two names of someone else of the run, run together', () => {
  it.each([
    ['AstridLindqvist', 'RoryOHale'],
    ['lindqvistastrid', 'ohalerory'],
    ['astrid_lindqvist', "Rory_O'Hale"],
    ['astrid.lindqvist', "Rory.O'Hale"],
    ['astrid_lindqvist, astrid.lindqvist, x', "Rory_O'Hale, Rory.O'Hale, x"],
  ])('are theirs: %s', (text, expected) => {
    expect(ofAnother(text)).toBe(expected);
  });

  it.each([
    ['of two words', 'Rose', 'Water', 'rosewater'],
    ['of three letters', 'Ana', 'Lindqvist', 'analindqvist'],
    ['alone', 'Astrid', 'Lindqvist', 'astrid_count lindqvist_table astrids'],
    ['in a longer word', 'Astrid', 'Lindqvist', 'astridlindqvistson'],
  ])('are left where they are %s', (_what, first, last, text) => {
    expect(ofAnother(text, first, last)).toBe(text);
  });

  it('takes a last name of several words, and one of several first names', () => {
    expect(ofAnother('annevandermeer', 'Anne', 'van der Meer')).toBe('roryohale');
    expect(ofAnother('JeanPierreLindqvist', 'Jean-Pierre', 'Lindqvist')).toBe('RoryOHale');
  });
});

describe('the two names run together, under rules someone wrote', () => {
  const names = new RunNames();
  names.addPerson({ id: '003000000000009AAA', first: 'Astrid', last: 'Lindqvist' }, () => ({
    first: 'Rory',
    last: 'Hale',
  }));

  it.each([
    'AstridLindqvist called',
    'AstridLindqvist-Astrid called',
    'astridlindqvist-martin, astrid',
  ])('are left with every character beside them: %s', (text) => {
    expect(redactText(text, { names: names.around({ Id: '500000000000001AAA' }), digest })).toBe(
      text,
    );
  });

  it('are what those rules write for the name a form gave', () => {
    const known = [
      { original: 'AstridLindqvist', masked: 'Grace Ashfield', field: 'SuppliedName' },
    ];
    const around = names.around({ Id: '500000000000001AAA' });
    expect(redactText('AstridLindqvist called', { known, names: around, digest })).toBe(
      'Grace Ashfield called',
    );
  });
});

describe('a login made of a last name and an initial', () => {
  it.each([
    ['login: zquorvath', 'login: gashfield'],
    ['Login : ZQUORVATH', 'Login : GASHFIELD'],
    ['identifiant zquorvath2', 'identifiant gashfield2'],
    ['username="quorvathz"', 'username="ashfieldg"'],
    ['nom d’utilisateur : zquorvath', 'nom d’utilisateur : gashfield'],
    ['Benutzername: zquorvath', 'Benutzername: gashfield'],
    ['ACME\\zquorvath', 'ACME\\gashfield'],
    ['vu par @zquorvath hier', 'vu par @gashfield hier'],
    ['https://x.example/users/zquorvath', 'https://x.example/users/gashfield'],
    ['https://x.example/?by=zquorvath&n=2', 'https://x.example/?by=gashfield&n=2'],
  ])('is theirs where the text says it is one: %s', (text, expected) => {
    expect(ofTheRecord(text)).toBe(expected);
  });

  it('is the one of someone else of the run too', () => {
    expect(ofAnother('login: alindqvist, @lindqvista')).toBe('login: rohale, @ohaler');
  });

  it.each([
    'zquorvath a appelé',
    'login: service, user: martin.batch',
    'login requis, utilisateur inconnu',
    'https://zquorvath.example/page',
    '@zquorvath.example',
  ])('is nothing where no login is said: %s', (text) => {
    expect(ofTheRecord(text)).toBe(text);
    expect(ofAnother(text.replaceAll('zquorvath', 'alindqvist'))).toBe(
      text.replaceAll('zquorvath', 'alindqvist'),
    );
  });

  it('is no word: a last name that is one makes another with an initial', () => {
    expect(ofTheRecord('login: sprice', person('Sam', 'Price'))).toBe('login: sprice');
    expect(ofTheRecord('login: srose', person('Sam', 'Rose'))).toBe('login: srose');
  });

  it('is what a field of that name holds alone', () => {
    const known = person('Zelmirande', 'Quorvath');
    const read = (field: string): string => redactShortText('zquorvath', { known, digest, field });
    expect(read('Login__c')).toBe('gashfield');
    expect(read('Product_Code__c')).toBe('zquorvath');
  });
});

describe('what is looked for', () => {
  it('is two names of four letters or more, one of them no word of a sentence', () => {
    expect(areLookedForTogether({ first: 'rose', last: 'water' })).toBe(false);
    expect(areLookedForTogether({ first: 'rose', last: 'quorvath' })).toBe(true);
    expect(areLookedForTogether({ first: 'zoe', last: 'quorvath' })).toBe(false);
    expect(areLookedForTogether({ first: 'zelmirande', last: 'o hale' })).toBe(false);
  });

  it('is a last name of four letters or more in a login, no word of a sentence', () => {
    expect(isLookedForInALogin('quorvath')).toBe(true);
    expect(isLookedForInALogin('roy')).toBe(false);
    expect(isLookedForInALogin('rose')).toBe(false);
  });
});

describe('writtenTogether', () => {
  it('writes the case of what it replaces, and no sign of a name', () => {
    expect(writtenTogether('astridlindqvist', 'Rory', "O'Hale")).toBe('roryohale');
    expect(writtenTogether('ASTRIDLINDQVIST', 'Rory', "O'Hale")).toBe('RORYOHALE');
    expect(writtenTogether('AstridLindqvist', 'Rory', "O'Hale")).toBe('RoryOHale');
  });

  it('writes the token where the run empties one of the two', () => {
    expect(writtenTogether('AstridLindqvist', null, 'Hale')).toBe('[REDACTED]');
  });
});

describe('loginsIn', () => {
  const read = (text: string, field?: string): string[] =>
    loginsIn(text, [], field).map(({ start, end, login }) => {
      expect(text.slice(start, end)).toBe(login);
      return login;
    });

  it.each([
    'login',
    'Log-in',
    'logon',
    'user',
    'user name',
    'USER_ID',
    'uid',
    'alias',
    'sAMAccountName',
    'identifiant',
    'utilisateur',
    'Benutzer',
    'Benutzerkennung',
    'Kennung',
    'Anmeldename',
    'usuario',
    'usuário',
    'utente',
  ])('gives the one after each word that says it: %s', (word) => {
    expect(read(`${word}: zquorvath`)).toEqual(['zquorvath']);
  });

  it('gives the letters of each, its number left out', () => {
    expect(read('Login: zquorvath12; ACME\\alindqvist')).toEqual(['zquorvath', 'alindqvist']);
    expect(read('zquorvath3', 'User_Name__c')).toEqual(['zquorvath']);
    expect(read('zquorvath3', 'Name')).toEqual([]);
  });
});
