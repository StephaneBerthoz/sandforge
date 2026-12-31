import { describe, expect, it } from 'vitest';
import {
  areLookedForTogether,
  isLookedForInALogin,
  loginsIn,
  mayHoldALogin,
  writtenTogether,
} from './namesRunTogether.js';
import { lastKeyOf, PeopleOfTheRun } from '../forge/peopleOfTheRun.js';
import { RunNames } from './runNames.js';
import { redactShortText } from './shortTextRedaction.js';
import { redactText, type KnownValue } from './textRedaction.js';
import { linksOf } from './webAddresses.js';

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
    ['https://x.example/astridlindqvist/2', 'https://x.example/roryohale/2'],
    ['https://x.example/?q=lindqvistastrid', 'https://x.example/?q=ohalerory'],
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
    ['https://x.example/u/zquorvath2/repos', 'https://x.example/u/gashfield2/repos'],
    ['https://net.example/in/zquorvath/', 'https://net.example/in/gashfield/'],
    ['https://x.example/~zquorvath', 'https://x.example/~gashfield'],
    ['https://x.example/@zquorvath', 'https://x.example/@gashfield'],
    ['https://x.example/?os_username=zquorvath', 'https://x.example/?os_username=gashfield'],
    [
      'https://x.example/?q=author%3Azquorvath+open',
      'https://x.example/?q=author%3Agashfield+open',
    ],
    ['https://git.example/zquorvath/app', 'https://git.example/gashfield/app'],
    ['www.github.com/zquorvath', 'www.github.com/gashfield'],
    ['voir https://x.example/users/zquorvath.', 'voir https://x.example/users/gashfield.'],
    ['(https://x.example/users/zquorvath)', '(https://x.example/users/gashfield)'],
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
    'https://x.example/zquorvath/2026',
    'https://x.example/?q=zquorvath',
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

  it('is whoever a link asks a page as', () => {
    const known = person('Zelmirande', 'Quorvath');
    const link = (asked: string): string => `https://${asked}@git.example/app.git`;
    expect(redactShortText(link('zquorvath'), { known, digest })).toBe(link('gashfield'));
    expect(redactShortText(link('zquorvath:x1'), { known, digest })).toBe(link('gashfield:x1'));
    expect(redactShortText(link('build'), { known, digest })).toBe(link('build'));
  });

  it.each(['login: bquorvath', 'user quorvatha', 'https://x.example/users/bquorvath'])(
    'is someone else with an initial of none of their first names: %s',
    (text) => {
      expect(ofTheRecord(text)).toBe(text);
      const other = text.replace('quorvath', 'lindqvist');
      expect(ofAnother(other)).toBe(other === 'user lindqvista' ? 'user ohaler' : other);
    },
  );

  /** A text about no one, where the run copies people of these names, each with the first letter a word needs. */
  function ofMany(text: string, record: Record<string, string> = {}): [string, string[]] {
    const names = new RunNames();
    const people = new PeopleOfTheRun(true);
    const those = [
      ['Ian', 'Martin'],
      ['Carl', 'Ross'],
      ['Bruno', 'Rand'],
      ['Omar', 'Rand'],
      ['Sam', 'Tran'],
      ['Nora', 'Vega'],
      ['Nils', 'Cano'],
      ['Tess', 'Rans'],
    ];
    those.forEach(([first, last], at) => {
      const id = `00300000000001${at}AAA`;
      names.addPerson({ id, first, last }, () => ({ first: 'Rory', last: `Hale${at}` }));
      people.addPerson(id, first, last);
    });
    const own = { Id: '500000000000001AAA', ...record };
    const written = redactText(text, { names: names.around(own), digest, machines: true });
    expect(redactShortText(text, { names: names.around(own), digest })).toBe(written);
    return [written, [...people.foundIn(text, own)]];
  }

  it.each([
    'https://bar.example/cocktails/martini',
    'https://shop.example/brand/12',
    '<img src="https://cdn.example/brand/logo.png">',
    'https://health.example/cross/2026',
    'https://food.example/menu/vegan',
    'https://x.example/?lang=trans',
    'https://x.example/users/brand',
    'https://x.example/?user=vegan',
    'user brand guidelines',
    'login: canon, @martini',
    'src\\brand\\logo.png',
    // The letter of no one of that name.
    'login: jmartin, login: prand, @jross',
  ])('leaves a word that is a last name with a letter, and counts none: %s', (text) => {
    expect(ofMany(text)).toEqual([text, []]);
  });

  it('is the one with that initial, of several people of one last name', () => {
    expect(ofMany('login: orand, login: imartin')).toEqual([
      'login: rhale3, login: rhale0',
      [lastKeyOf('Rand'), lastKeyOf('Martin')],
    ]);
  });

  it('is anyone of that last name the text is about, where no first name of theirs is held', () => {
    const names = new RunNames();
    const id = '003000000000009AAA';
    names.addPerson({ id, first: null, last: 'Quorvath' }, () => ({ first: null, last: 'Hale' }));
    const written = (record: Record<string, string>): string =>
      redactText('login: zquorvath', { names: names.around(record), digest, machines: true });
    expect(written({ Id: '500000000000001AAA', ContactId: id })).toBe('login: zhale');
    expect(written({ Id: '500000000000001AAA' })).toBe('login: zquorvath');
  });

  it('is whoever a field names whole too', () => {
    const names = new RunNames();
    names.addWhole('500000000000009AAA', 'Astrid Lindqvist', () => 'Rory Hale');
    const read = redactText('login: alindqvist, login: blindqvist', {
      names: names.around({ Id: '500000000000001AAA' }),
      digest,
      machines: true,
    });
    expect(read).toBe('login: rhale, login: blindqvist');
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

  it('gives the one a path says a user by, out of any link', () => {
    expect(read('voir /users/zquorvath, puis user/alindqvist')).toEqual([
      'zquorvath',
      'alindqvist',
    ]);
    expect(ofAnother('voir /users/alindqvist')).toBe('voir /users/rohale');
    expect(ofAnother('/users/brand, /user/settings')).toBe('/users/brand, /user/settings');
  });

  it('gives the letters of each, its number left out', () => {
    expect(read('Login: zquorvath12; ACME\\alindqvist')).toEqual(['zquorvath', 'alindqvist']);
    expect(read('zquorvath3', 'User_Name__c')).toEqual(['zquorvath']);
    expect(read('zquorvath3', 'Name')).toEqual([]);
  });
});

describe('what says a login', () => {
  const logins = (text: string): string[] =>
    loginsIn(text, linksOf(text)).flatMap(({ login, isAPage }) => (isAPage ? [] : [login]));

  it.each([
    'login logon user username uid alias identifiant utilisateur benutzer kennung anmeldename usuario',
    'utente skype slack teams twitter instagram telegram discord github gitlab linkedin facebook',
    'messenger viber wechat handle pseudo nick nickname mailbox',
  ])('is each of its words, whose look at a text lets it be read: %s', (words) => {
    for (const word of words.split(' ')) {
      expect([word, mayHoldALogin(`${word}: zquorvath`)]).toEqual([word, true]);
      expect([word, logins(`${word}: zquorvath`)]).toEqual([word, ['zquorvath']]);
    }
  });

  it('is an answer of a link that names whom it is of, and the page of a site that is of someone', () => {
    for (const name of ['email', 'e-mail', 'mail', 'to', 'contact', 'customer']) {
      expect(logins(`https://x.example/?${name}=zquorvath`)).toEqual(['zquorvath']);
    }
    expect(logins('github.com/zquorvath and linkedin.com/in/zquorvath')).toEqual([
      'zquorvath',
      'zquorvath',
    ]);
    expect(logins('https://x.example/?colour=zquorvath x.example/zquorvath')).toEqual([]);
  });
});
