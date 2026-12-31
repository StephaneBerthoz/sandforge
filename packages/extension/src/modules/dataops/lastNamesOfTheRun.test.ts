import { describe, expect, it } from 'vitest';
import { RunNames, type NameWritten } from './runNames.js';
import { redactShortText } from './shortTextRedaction.js';
import { redactText } from './textRedaction.js';

const digest = (): string => 'a'.repeat(64);

const ASTRID = '003000000000001AAA';
const OTHER = '003000000000002AAA';
const CASE = '500000000000001AAA';
const ABOUT = { Id: CASE, ContactId: ASTRID };

/** The names of a run that writes "Grace Ashfield" for the person given. */
function naming(
  first: string | null,
  last: string,
  written: NameWritten = { first: 'Grace', last: 'Ashfield' },
): RunNames {
  const names = new RunNames();
  names.addPerson({ id: ASTRID, first, last }, () => written);
  return names;
}

/** A text of a record, as a long text and as a short one. */
function read(names: RunNames, text: string, record: Record<string, unknown> = ABOUT): string {
  const around = names.around(record);
  const long = redactText(text, { names: around, digest });
  if (!text.includes('<')) {
    expect(redactShortText(text, { names: around, digest }), text).toBe(long);
  }
  return long;
}

const doubts = (names: RunNames, text: string, record: Record<string, unknown> = ABOUT): string[] =>
  names.doubtsIn(text, record).map(({ start, end }) => text.slice(start, end));

describe('the last name alone of whoever a text is about', () => {
  it('goes from a case about a contact, whose own record is given another one', () => {
    const names = naming('Astrid', 'Lindqvist');
    expect(read(names, 'Mme Lindqvist signale un colis perdu, la rappeler')).toBe(
      'Mme Ashfield signale un colis perdu, la rappeler',
    );
    // On her own record, by either length of its id, and on a task about her.
    for (const record of [{ Id: ASTRID }, { Id: ASTRID.slice(0, 15) }, { WhoId: ASTRID }]) {
      expect(read(names, 'lindqvist a rappelé', record)).toBe('Ashfield a rappelé');
    }
    // On a record about someone else, or no one, nothing says whose it is.
    for (const record of [{ ContactId: OTHER }, {}]) {
      expect(read(names, 'lindqvist a rappelé, vu Lindqvist', record)).toBe(
        'lindqvist a rappelé, vu Lindqvist',
      );
    }
  });

  it('is read with its hyphens, its particles, its accents and what shows a possession', () => {
    const cases: Array<[last: string, text: string, expected: string]> = [
      ['Lindqvist', "Lindqvist's order, LINDQVIST’S", "Ashfield's order, Ashfield’S"],
      ['Lindqvist', 'Lindqvists Paket, Frau Lindqvists', 'Ashfields Paket, Frau Ashfields'],
      ['Klein', 'das ist Kleins Paket', 'das ist Ashfields Paket'],
      ['Lefèvre', 'LEFEVRE, lefèvre, Lefe\u0300vre', 'Ashfield, Ashfield, Ashfield'],
      ['de la Fontenelle', 'M. De La Fontenelle, Mme Fontenelle', 'M. Ashfield, Mme Ashfield'],
      ["O'Brien", 'O’Brien called, o&#39;brien', 'Ashfield called, Ashfield'],
      ['Garcia Lopez', 'Sra. Garcia, Lopez Garcia, Lopez', 'Sra. Ashfield, Ashfield, Ashfield'],
      // Said twice in a row, it is one name each time, and the first name after it goes with the second.
      ['Garcia Lopez', 'Garcia Lopez\nGARCIA LOPEZ ASTRID', 'Ashfield\nAshfield Grace'],
      ['Garcia-Lopez', 'Garcia-Lopez. Garcia-Lopez, Astrid', 'Ashfield. Ashfield, Grace'],
      ['Lindqvist', 'Mme Lindqvist-Berg', 'Mme Ashfield'],
      ['Lindqvist', "l'appel d'Lindqvist", "l'appel d'Ashfield"],
      ['Иванова', 'Звонила Иванова', 'Звонила Ashfield'],
    ];
    for (const [last, text, expected] of cases) {
      expect(redactText(text, { names: naming('Astrid', last).around(ABOUT), digest }), text).toBe(
        expected,
      );
    }
  });

  it('stays within another name, a street, an address and a link', () => {
    const names = naming('Astrid', 'Martin');
    for (const text of [
      'la rue Saint-Martin, 12 rue Martin',
      'Martinez, StMartin',
      'https://example.com/martin?for=Martin',
      "O'Martin",
    ]) {
      expect(read(names, text), text).toBe(text);
    }
    expect(read(naming('Anne', 'Cook'), 'a Thomas Cook voucher')).toBe('a Thomas Cook voucher');
  });

  it('is found for someone with no first name, or a service for one', () => {
    for (const first of [null, '', 'Service', '[unknown]']) {
      const names = naming(first, 'Lindqvist');
      expect(names.size).toBe(1);
      expect(read(names, 'Mme Lindqvist, puis lindqvist')).toBe('Mme Ashfield, puis Ashfield');
    }
  });

  it('says no one where its field holds a service or a test, but after a civility', () => {
    const names = naming('Service', 'Client');
    expect(read(names, 'Appeler le Service Client, Client mécontent')).toBe(
      'Appeler le Service Client, Client mécontent',
    );
    expect(read(naming('Astrid', 'Kunde'), 'Kunde ruft an, Frau Kunde')).toBe(
      'Kunde ruft an, Frau Ashfield',
    );
  });

  it('is what the run writes, and the token where it writes nothing', () => {
    expect(read(naming('Astrid', 'Lindqvist', { first: 'X', last: null }), 'Mme Lindqvist')).toBe(
      'Mme [REDACTED]',
    );
    // Written as read, it stays.
    const kept = naming('Astrid', 'Lindqvist', { first: 'Grace', last: 'Lindqvist' });
    expect(read(kept, 'Mme Lindqvist')).toBe('Mme Lindqvist');
  });

  it('is written after a full name and before a first name alone', () => {
    const names = naming('Martin', 'Lindqvist');
    names.addPerson({ id: OTHER, first: 'Paul', last: 'Martin' }, () => ({
      first: 'Sam',
      last: 'Birch',
    }));
    const about = { ContactId: ASTRID, WhoId: OTHER };
    expect(read(names, 'Paul Martin; M. Martin; Martin Lindqvist; avec Martin', about)).toBe(
      'Sam Birch; M. Birch; Grace Ashfield; avec Grace',
    );
  });

  it('is found for the fifty-first person of one name on their own record', () => {
    const names = new RunNames();
    for (let at = 0; at < 60; at++) {
      names.addPerson(
        { id: `003${String(at).padStart(12, '0')}`, first: 'Astrid', last: 'Lindqvist' },
        () => ({ first: `First${at}`, last: `Last${at}` }),
      );
    }
    expect(names.size).toBe(60);
    expect(read(names, 'lindqvist et Astrid', { ContactId: '003000000000055' })).toBe(
      'Last55 et First55',
    );
  });

  it('is found for whoever wrote in, where their address says the name is theirs', () => {
    const names = new RunNames();
    const record = { Id: CASE };
    names.addSender(
      [CASE],
      'Astrid Lindqvist',
      () => 'Grace Ashfield',
      'astrid.lindqvist@a.example',
    );
    expect(read(names, 'Mme Lindqvist rappellera, lindqvist aussi', record)).toBe(
      'Mme Ashfield rappellera, Ashfield aussi',
    );
    // A name no address proves may be a tool's: after a civility alone.
    const tool = new RunNames();
    tool.addSender([CASE], 'Microsoft Teams', () => 'Grace Ashfield', 'noreply@a.example');
    expect(read(tool, 'Teams is down, Mr Teams called', record)).toBe(
      'Teams is down, Mr Ashfield called',
    );
  });
});

describe('a last name that is a word as well, in a text about its person', () => {
  it.each([
    [
      'Petit',
      'M. Petit et son petit colis. Petit a rappelé.',
      'M. Ashfield et son petit colis. Ashfield a rappelé.',
    ],
    ['Long', 'Ask Long about the long call', 'Ask Ashfield about the long call'],
    ['Rose', 'the rose garden of Rose', 'the rose garden of Ashfield'],
    ['Young', 'call young tomorrow, a young team', 'call Ashfield tomorrow, a young team'],
    ['Klein', 'klein hat angerufen, ein klein wenig', 'Ashfield hat angerufen, ein klein wenig'],
    ['Costa', 'Contato: Costa. A costa do cliente', 'Contato: Ashfield. A costa do cliente'],
    ['May', 'May called on May 5, back in May', 'Ashfield called on May 5, back in May'],
    ['Page', 'Page called about Page 3', 'Ashfield called about Page 3'],
    ['Paris', '75008 Paris, vu Paris hier', '75008 Paris, vu Ashfield hier'],
    ['Le', 'Mme Le et le client de Mme Le Goff', 'Mme Ashfield et le client de Mme Le Goff'],
    ['Li', 'avec Li, li-ion', 'avec Ashfield, li-ion'],
  ])('%s: %s', (last, text, expected) => {
    expect(read(naming('Astrid', last), text)).toBe(expected);
  });

  it('is left and said where nothing beside it tells which', () => {
    for (const [last, text, left] of [
      ['Long', 'Long call with the client', 'Long'],
      ['Petit', 'Petit colis perdu', 'Petit'],
      ['Petit', 'colis de petit perdu', 'petit'],
      ['PETIT', 'PETIT COLIS PERDU', 'PETIT'],
      ['Price', 'Price confirmed by phone', 'Price'],
      ['de la Tour', 'Vu Tour ce matin', 'Tour'],
    ]) {
      const names = naming('Astrid', last);
      expect(read(names, text), text).toBe(text);
      expect(doubts(names, text), text).toEqual([left]);
      // In a text about someone else, it is the word.
      expect(doubts(names, text, { ContactId: OTHER }), text).toEqual([]);
    }
    // What the sentence says as a word is in no doubt.
    expect(doubts(naming('Astrid', 'Long'), 'It took a long time. Better')).toEqual([]);
    expect(doubts(naming('Astrid', 'Page'), 'Voir Page 3')).toEqual([]);
  });
});

describe('a last name with the "s" of a possession, in a text about its person', () => {
  it('is theirs, a first name as well or not, and a word after a title alone', () => {
    for (const [last, text, expected] of [
      ['Martin', 'Martins Paket fehlt', 'Ashfields Paket fehlt'],
      ['Martin', 'Frau Martins Paket', 'Frau Ashfields Paket'],
      ['Long', 'Herr Longs Vertrag', 'Herr Ashfields Vertrag'],
      ['Wu', 'Frau Wus Paket', 'Frau Ashfields Paket'],
      ['Thomas', 'Herr Thomas ruft an', 'Herr Ashfield ruft an'],
      // Another word of a sentence, and not theirs.
      [
        'Price',
        'New Prices from Monday, prices to check',
        'New Prices from Monday, prices to check',
      ],
      ['Petit', 'Petits colis perdus, les petits colis', 'Petits colis perdus, les petits colis'],
      ['Ba', 'là bas', 'là bas'],
    ]) {
      expect(read(naming('Astrid', last), text), text).toBe(expected);
    }
    expect(doubts(naming('Astrid', 'Price'), 'New Prices from Monday')).toEqual(['Price']);
  });

  it('is that of someone else the run holds, or of no one it holds', () => {
    const names = naming('Astrid', 'Martin');
    expect(read(names, 'Frau Martins ruft an', { ContactId: OTHER })).toBe('Frau Martins ruft an');
    names.addPerson({ id: OTHER, first: 'Ana', last: 'Martins' }, () => ({
      first: 'Eve',
      last: 'Birch',
    }));
    expect(read(names, 'Frau Martins ruft an')).toBe('Frau Birch ruft an');
  });
});

describe('a last name of two letters, in a text about its person', () => {
  it.each([
    ['Wu', 'wu a rappelé, dossier wu', 'Ashfield a rappelé, dossier Ashfield'],
    ['Wu', 'Rappeler WU demain', 'Rappeler Ashfield demain'],
    ['Ng', 'RAPPELER NG DEMAIN', 'RAPPELER Ashfield DEMAIN'],
    ['Ng', 'parcel for ng lost', 'parcel for Ashfield lost'],
    ['Xu', 'XU PREFERS MAIL. xu prefers mail', 'Ashfield PREFERS MAIL. Ashfield prefers mail'],
    ['Do', 'Mr Do called. Do not call, i do', 'Mr Ashfield called. Do not call, i do'],
    ['Le', 'Vu avec Le hier. Le colis, le client', 'Vu avec Ashfield hier. Le colis, le client'],
    ['An', 'an order for An, AN ORDER', 'an order for Ashfield, AN ORDER'],
  ])('%s: %s', (last, text, expected) => {
    expect(read(naming('Astrid', last), text)).toBe(expected);
  });

  it('stays in a text about someone else, but after a title', () => {
    const names = naming('Astrid', 'Wu');
    for (const [text, expected] of [
      ['wu a rappelé, WU aussi', 'wu a rappelé, WU aussi'],
      ['vu Mme Wu', 'vu Mme Ashfield'],
      ['vu mme wu', 'vu mme Ashfield'],
    ]) {
      expect(read(names, text, { ContactId: OTHER })).toBe(expected);
    }
  });
});

describe('a last name in a text of Japanese', () => {
  it('goes from a text about its person, with what it is called by or not', () => {
    const names = naming('太郎', '佐藤');
    expect(read(names, '佐藤様から電話がありました。佐藤さんに連絡')).toBe(
      'Ashfield様から電話がありました。Ashfieldさんに連絡',
    );
    expect(read(names, '佐藤から電話')).toBe('Ashfieldから電話');
    expect(read(names, '佐藤太郎様、佐藤太郎に連絡')).toBe(
      'Ashfield Grace様、Ashfield Graceに連絡',
    );
    expect(read(naming('Astrid', 'Lindqvist'), 'Lindqvist様から電話')).toBe('Ashfield様から電話');
  });

  it('stays within a longer name, a place and a word', () => {
    expect(read(naming('花子', '林'), '林様、小林様、森林の写真')).toBe(
      'Ashfield様、小林様、森林の写真',
    );
    expect(read(naming('花子', '山口'), '山口県の山口様')).toBe('山口県のAshfield様');
  });
});

describe('the last name of anyone the run copies, after a civility', () => {
  const names = naming('Astrid', 'Lindqvist');
  const other = { Id: '00T000000000001AAA', WhoId: OTHER };

  it('goes from a text about someone else, and stays without a civility', () => {
    expect(read(names, 'vu avec Mme Lindqvist au comptoir', other)).toBe(
      'vu avec Mme Ashfield au comptoir',
    );
    expect(read(names, 'vu avec M. Tor Lindqvist-Berg et Lindqvist', other)).toBe(
      'vu avec M. Tor Lindqvist-Berg et Lindqvist',
    );
    expect(read(names, '佐藤様, Lindqvist様', other)).toBe('佐藤様, Ashfield様');
  });

  it('is that of whoever the record is tied to, of two people of one last name', () => {
    const two = naming('Astrid', 'Lindqvist');
    two.addPerson({ id: OTHER, first: 'Erik', last: 'Lindqvist' }, () => ({
      first: 'Sam',
      last: 'Birch',
    }));
    expect(read(two, 'Mme Lindqvist a appelé', { ContactId: OTHER })).toBe('Mme Birch a appelé');
    expect(read(two, 'Mme Lindqvist a appelé', ABOUT)).toBe('Mme Ashfield a appelé');
    // Of neither: one of the two, and never the real one.
    expect(read(two, 'Mme Lindqvist a appelé', { ContactId: '003000000000009' })).toBe(
      'Mme Ashfield a appelé',
    );
  });

  it('is found by the word a person is called by of a longer one, and for a name one field holds', () => {
    expect(read(naming('Ana', 'García López'), 'con la Sra. García', other)).toBe(
      'con la Sra. Ashfield',
    );
    const whole = new RunNames();
    whole.addWhole(CASE, 'Tor Lindqvist', () => 'Sam Birch');
    whole.addWhole(CASE, 'Weber, Eva', () => null);
    expect(read(whole, 'Mr Lindqvist and Frau Weber', other)).toBe('Mr Birch and Frau [REDACTED]');
  });

  it('stays where the civility is a word or a unit, or the name goes on as another', () => {
    const cases: Array<[last: string, text: string]> = [
      ['Long', 'Call Me Long, 24 hr long, 5 m. long, we miss long calls'],
      ['Petit', 'taille M. Petit modèle, un don petit'],
      ['Price', 'D. Price list'],
      ['Martin', 'vu M. Martin Dubois'],
      ['Le', 'Mme Le Goff, Mme le Maire'],
      ['Lindqvist', 'Mme Lindqvist-Berg'],
    ];
    for (const [last, text] of cases) {
      expect(read(naming('Astrid', last), text, other), text).toBe(text);
    }
    expect(doubts(naming('Astrid', 'Long'), 'Call Me Long', other)).toEqual(['Long']);
  });

  it('is found again where the text named its person, by both names or after a civility', () => {
    expect(read(names, 'Mme Lindqvist a appelé. Lindqvist rappellera.', other)).toBe(
      'Mme Ashfield a appelé. Ashfield rappellera.',
    );
    expect(read(names, 'Lindqvist first. Astrid Lindqvist called.', other)).toBe(
      'Ashfield first. Grace Ashfield called.',
    );
    expect(read(names, '<p>Lindqvist</p><p>Mme Lindqvist</p>', other)).toBe(
      '<p>Ashfield</p><p>Mme Ashfield</p>',
    );
    // A word, a first name of anyone else, and another name stay.
    expect(read(naming('Ana', 'Petit'), 'Mme Petit, Petit colis, un Petit', other)).toBe(
      'Mme Ashfield, Petit colis, un Petit',
    );
    expect(read(naming('Ana', 'Martin'), 'Mme Martin, puis Martin', other)).toBe(
      'Mme Ashfield, puis Martin',
    );
    expect(read(names, 'Mme Lindqvist et Lindqvist-Berg', other)).toBe(
      'Mme Ashfield et Lindqvist-Berg',
    );
  });

  it('is read across the tags of a rich text, and not across its paragraphs', () => {
    const petit = naming('Ana', 'Petit');
    expect(read(petit, '<p>Mme <b>Petit</b> rappelle</p>', other)).toBe(
      '<p>Mme <b>Ashfield</b> rappelle</p>',
    );
    expect(read(petit, '<p>Bonjour Madame</p><p>Petit colis perdu</p>', other)).toBe(
      '<p>Bonjour Madame</p><p>Petit colis perdu</p>',
    );
    expect(read(petit, '<p>Mme&nbsp;Petit</p><img alt="Mme Petit">', other)).toBe(
      '<p>Mme&nbsp;Ashfield</p><img alt="Mme Ashfield">',
    );
  });
});

describe('the first name of someone the run does not hold, beside a last name of it', () => {
  it('becomes the token, so that no one of the family is named', () => {
    const names = naming('Astrid', 'Lindqvist');
    for (const [text, expected] of [
      ['Tor Lindqvist a appelé', '[REDACTED] Ashfield a appelé'],
      ['vu avec Lindqvist Tor', 'vu avec Ashfield [REDACTED]'],
      ['Lindqvist, Tor', 'Ashfield, [REDACTED]'],
      ['avec Torvald Lindqvist', 'avec [REDACTED] Ashfield'],
      ['Mr. Karl-Erik Lindqvist', 'Mr. [REDACTED] Ashfield'],
      ['TOR LINDQVIST', '[REDACTED] Ashfield'],
    ]) {
      expect(read(names, text), text).toBe(expected);
    }
    expect(read(names, 'vu avec M. Tor Lindqvist', { ContactId: OTHER })).toBe(
      'vu avec M. [REDACTED] Ashfield',
    );
  });

  it('is written where the run holds them, and is that of the record where it is theirs', () => {
    const names = naming('Astrid', 'Lindqvist');
    names.addPerson({ id: OTHER, first: 'Tor', last: 'Lindqvist' }, () => ({
      first: 'Sam',
      last: 'Birch',
    }));
    expect(read(names, 'Tor Lindqvist, Astrid et Lindqvist')).toBe('Sam Birch, Grace et Ashfield');
  });

  it('is that of someone else the run holds, where their last name follows it', () => {
    const names = naming('Astrid', 'Lindqvist');
    names.addPerson({ id: OTHER, first: 'Marie', last: 'Dupont' }, () => ({
      first: 'Sam',
      last: 'Birch',
    }));
    for (const [text, expected] of [
      ['Vu Mme Lindqvist Marie Dupont hier', 'Vu Mme Ashfield Sam Birch hier'],
      ['Mme Lindqvist\u00a0Marie Dupont', 'Mme Ashfield\u00a0Sam Birch'],
      ['Mme Lindqvist Marie', 'Mme Ashfield [REDACTED]'],
      ['Mme Lindqvist Marie Durand', 'Mme Ashfield [REDACTED] Durand'],
      ['Mme Lindqvist Marie, Dupont', 'Mme Ashfield [REDACTED], Dupont'],
    ]) {
      expect(read(names, text), text).toBe(expected);
    }
    // On a record about her, her last name needs no civility.
    expect(read(names, 'Vu Lindqvist Marie Dupont')).toBe('Vu Ashfield Sam Birch');
  });

  it('is no civility, no thing, no verb and no town', () => {
    const names = naming('Astrid', 'Lindqvist');
    for (const text of [
      'Mme Lindqvist, Dossier Lindqvist, le Groupe Lindqvist',
      'Will Lindqvist call? Grant Lindqvist access. Mark Lindqvist as done',
      'Voir Lindqvist May 5, Lindqvist, Paris',
      'Mme Lindqvist, Paul a appelé',
      'avec Mme Lindqvist, Rose et Paul',
      'Lindqvist, Paul Durand',
      'mit Paket Lindqvist, SAV Lindqvist',
      'https://example.com/tor Lindqvist',
    ]) {
      expect(read(names, text), text).toBe(text.replaceAll('Lindqvist', 'Ashfield'));
    }
  });
});

describe('a name one field of a record holds whole, in the texts of that record', () => {
  /** What a web form left on a case: the name of who wrote in, with no address that proves it. */
  const wroteIn = (name: string, written: string | null = 'Grace Ashfield'): RunNames => {
    const names = new RunNames();
    names.addSender([CASE], name, () => written);
    return names;
  };
  const OF_THE_CASE = { Id: CASE };

  it.each([
    ['Will Müller', 'M. Müller signe, muller rappellera', 'M. Ashfield signe, Ashfield rappellera'],
    ['Hope de la Tour', 'Vu avec Mme de la Tour. DE LA TOUR', 'Vu avec Mme Ashfield. Ashfield'],
    ['Jean Young-Durand', 'J. Young-Durand, young durand', 'G. Ashfield, Ashfield'],
    ['LINDQVIST Astrid', 'lindqvist a rappelé', 'Ashfield a rappelé'],
    ['Lindqvist, Astrid', 'lindqvist a rappelé', 'Ashfield a rappelé'],
    ['Zyra Lindqvist', 'lindqvist a rappelé', 'Ashfield a rappelé'],
    ['Kwame Young', 'Vu avec Young hier', 'Vu avec Ashfield hier'],
    ['Astrid Lindqvist', 'Rappeler Astrid demain', 'Rappeler Grace demain'],
  ])('has the names of %s looked for alone: %s', (name, text, expected) => {
    expect(read(wroteIn(name), text, OF_THE_CASE)).toBe(expected);
    // The same of a field no sender types, an assistant's or a spouse's.
    const whole = new RunNames();
    whole.addWhole(CASE, name, () => 'Grace Ashfield');
    expect(read(whole, text, OF_THE_CASE)).toBe(expected);
    // Nothing says whose they are on another record.
    const elsewhere = text.replace(/(?:M\.|avec Mme) .*?(?=[,.])/, '');
    expect(read(whole, elsewhere, { Id: '500000000000009AAA' })).toBe(elsewhere);
  });

  it.each([
    ['Microsoft Teams', 'Teams is down, the team says'],
    ['Acme Support', 'Support is closed'],
    ['Service Commercial', 'le Commercial rappellera'],
    ['Young', 'Vu avec Young hier'],
    ['Rose Marchand', 'Le marchand de fleurs aime la rose rouge'],
    ['Hope de la Tour', 'We hope to see la tour Eiffel'],
    ['Jean Long', 'A long call'],
  ])('leaves what says no one, or a word: %s', (name, text) => {
    expect(read(wroteIn(name), text, OF_THE_CASE)).toBe(text);
  });

  it.each([
    ['M. Dupont', 'M. Dupont signe, dupont rappellera', 'M. Ashfield signe, Ashfield rappellera'],
    ['Herr Dr. Weber', 'weber hat angerufen', 'Ashfield hat angerufen'],
    ['Pr Petit', 'Vu avec Petit hier', 'Vu avec Ashfield hier'],
    ['Dupont, Mme', 'dupont rappellera', 'Ashfield rappellera'],
    ['Le Goff', 'Vu avec Mme Goff', 'Vu avec Mme Ashfield'],
    ['M. Jean Dupont', 'dupont rappellera, dit Jean', 'Ashfield rappellera, dit Grace'],
    ['J. Long', 'Vu avec Long hier', 'Vu avec Ashfield hier'],
    ['Zyra Lindqvist', 'Rappeler Zyra demain', 'Rappeler Grace demain'],
    ['Li Wei', 'Mr Li called, li did', 'Mr Ashfield called, li did'],
    ['佐藤 健', '佐藤様より連絡。佐藤から電話', 'Ashfield様より連絡。Ashfieldから電話'],
    ['佐藤健', '佐藤様より連絡。佐藤から電話', 'Ashfield様より連絡。Ashfieldから電話'],
    ['王小明', '王先生来电', 'Ashfield先生来电'],
    ['長谷部 誠', '長谷部様', 'Ashfield様'],
  ])(
    'has %s, whatever it leaves out of their two names, looked for: %s',
    (name, text, expected) => {
      expect(read(wroteIn(name), text, OF_THE_CASE)).toBe(expected);
      const whole = new RunNames();
      whole.addWhole(CASE, name, () => 'Grace Ashfield');
      whole.addWhole('500000000000003AAA', name, () => 'Sam Birch');
      expect(read(whole, text, OF_THE_CASE)).toBe(expected);
      expect(whole.size).toBe(1);
      // The word it is without a civility, in a text about something else.
      const elsewhere = 'dupont, weber, petit, long, 佐藤から, 王';
      expect(read(whole, elsewhere, { Id: '500000000000009AAA' })).toBe(elsewhere);
    },
  );

  it('is that of anyone after a civility, and of a sender about their own message alone', () => {
    const other = { Id: '500000000000009AAA' };
    for (const [name, text, expected] of [
      ['Mme Dupont', 'Vu avec Mme Dupont, dupont', 'Vu avec Mme Ashfield, Ashfield'],
      ['佐藤健', '佐藤様', 'Ashfield様'],
    ]) {
      const whole = new RunNames();
      whole.addWhole(CASE, name, () => 'Grace Ashfield');
      expect(read(whole, text, other)).toBe(expected);
      const sent = wroteIn(name);
      expect(sent.size).toBe(1);
      expect(sent.sendersApart).toBe(1);
      expect(read(sent, text, other)).toBe(text);
      // One the run writes as read is no one to look for.
      const asRead = new RunNames();
      asRead.addWhole(CASE, name, () => name);
      expect(asRead.empty).toBe(true);
    }
  });

  it('is left out past the most people a run keeps, and the run says so', () => {
    const names = new RunNames(1);
    names.addWhole(CASE, 'Mme Dupont', () => 'Grace Ashfield');
    names.addWhole(ASTRID, 'Mme Weber', () => 'Sam Birch');
    expect(names.past).toEqual({ people: true });
    expect(read(names, 'Mme Weber', { WhoId: ASTRID })).toBe('Mme Weber');
  });

  it.each([
    ['M. Support', 'Le Support rappellera'],
    ['Mme Service Client', 'Le Service Client rappellera'],
    ['佐藤健', '佐賀県の田中様'],
    ['王小明', '王国の小明'],
    ['株式会社山田', '山田様、株式の件'],
    ['サポート センター', 'センターから電話、サポート終了'],
    ['Li Wei', 'the li element'],
  ])('leaves what %s does not say: %s', (name, text) => {
    expect(read(wroteIn(name), text, OF_THE_CASE)).toBe(text);
  });

  it('is written once for a name that is one word, with no initial of it', () => {
    expect(read(wroteIn('Jean Young-Durand', 'fake_1'), 'J. Young-Durand signe', OF_THE_CASE)).toBe(
      'fake_1 signe',
    );
    expect(read(wroteIn('Astrid Lindqvist', null), 'A. Lindqvist signe', OF_THE_CASE)).toBe(
      '[REDACTED] signe',
    );
  });

  it('comes after the name of the record itself, and is that of the person who has it', () => {
    const names = naming('Astrid', 'Lindqvist');
    names.addWhole(ASTRID, 'Eva Weber', () => 'Sam Birch');
    names.addWhole(ASTRID, 'Astrid Lindqvist', () => 'fake_2');
    names.addWhole(CASE, 'Astrid Lindqvist', () => 'fake_3');
    expect(read(names, 'lindqvist et weber, puis Eva et Astrid', { WhoId: ASTRID })).toBe(
      'Ashfield et Birch, puis Sam et Grace',
    );
    expect(read(names, 'lindqvist a rappelé', OF_THE_CASE)).toBe('Ashfield a rappelé');
  });
});

describe('what goes with a last name found alone', () => {
  it('is the initial of their first name, and no other', () => {
    const names = naming('Jean', 'Young');
    for (const [text, expected] of [
      ['J. Young signs', 'G. Ashfield signs'],
      ['vu j. young hier', 'vu g. Ashfield hier'],
      ['Mr J Young', 'Mr G Ashfield'],
      ['J.-P. Young', 'G. Ashfield'],
      ['YOUNG J.', 'Ashfield G.'],
      ['Young, J.', 'Ashfield, G.'],
      ['K. Lindqvist, plan K', 'K. Lindqvist, plan K'],
    ]) {
      expect(read(names, text), text).toBe(expected);
    }
    // Of whoever a civility calls, in a text about someone else.
    const other = { ContactId: OTHER };
    expect(read(naming('Astrid', 'Lindqvist'), 'Mme A. Lindqvist', other)).toBe('Mme G. Ashfield');
    // "M." is Mr, whoever it stands before.
    expect(read(naming('Marc', 'Lindqvist'), 'M. Lindqvist')).toBe('M. Ashfield');
  });

  it('is the other half of a name a hyphen joins, which no text keeps by itself', () => {
    const names = naming('Will', 'Müller');
    for (const [text, expected] of [
      ['Le contrat will müller-dupont reste', 'Le contrat Grace Ashfield reste'],
      ['vu Dupont-Müller hier', 'vu [REDACTED]-Ashfield hier'],
      ['vu W. Müller-Dupont hier', 'vu G. Ashfield hier'],
      ['Tor Müller-Dupont', '[REDACTED] Ashfield'],
      ['Mme Müller-Le Goff', 'Mme Ashfield'],
      [
        'Müller-Vertrag, dossier-müller, Müller-led',
        'Ashfield-Vertrag, dossier-Ashfield, Ashfield-led',
      ],
      ['suivi-Müller, Müller-2024', 'suivi-Ashfield, Ashfield-2024'],
    ]) {
      expect(read(names, text), text).toBe(expected);
    }
    // Of someone else, it is another name where no first name says it is theirs.
    const other = { ContactId: OTHER };
    expect(read(names, 'Mme Müller-Dupont', other)).toBe('Mme Müller-Dupont');
    const around = names.around(other);
    const text = 'Will Müller-Dupont';
    expect(redactText(text, { names: around, digest, machines: true })).toBe('Grace Ashfield');
    expect(redactShortText(text, { names: around, digest })).toBe('Grace Ashfield');
    expect(redactText(text, { names: around, digest })).toBe(text);
    expect(read(names, 'Will Müller-Vertrag', other)).toBe('Grace Ashfield-Vertrag');
  });

  it('is written once where it stands twice', () => {
    expect(read(naming('Astrid', 'Lindqvist'), 'Vu Lindqvist. Lindqvist rappellera')).toBe(
      'Vu Ashfield. Ashfield rappellera',
    );
  });
});
