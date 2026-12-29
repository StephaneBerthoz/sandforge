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
      ['Lindqvist', 'Mme Lindqvist-Berg', 'Mme Ashfield-Berg'],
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
      'Martinez, Martins, StMartin',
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
