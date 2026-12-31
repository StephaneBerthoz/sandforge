import { describe, expect, it } from 'vitest';
import { RunNames, type NameWritten } from './runNames.js';
import { redactShortText } from './shortTextRedaction.js';
import { namesCompany, redactText } from './textRedaction.js';

const digest = (): string => 'a'.repeat(64);

const CONTACT = '003000000000001AAA';
const OTHER = '003000000000002AAA';
const ACCOUNT = '001000000000001AAA';
const CASE = '500000000000001AAA';

/** The names of a run that writes "Alex Ashbury" for the person given. */
function naming(
  first: string,
  last: string,
  written: NameWritten = { first: 'Alex', last: 'Ashbury' },
  middle?: string,
): RunNames {
  const names = new RunNames();
  names.addPerson({ id: CONTACT, first, last, middle }, () => written);
  return names;
}

/**
 * A text of a record that points at no one, as the rules someone wrote write
 * it; and, in a run that anonymizes everything, a long one as a short one.
 */
function read(names: RunNames, text: string, record: Record<string, unknown> = {}): string {
  const around = names.around(record);
  const everything = redactText(text, { names: around, digest, machines: true });
  expect(redactShortText(text, { names: around, digest })).toBe(everything);
  return redactText(text, { names: around, digest });
}

describe('a first name that is a word too, alone in a tag of a rich text', () => {
  const names = naming('Rose', 'Waters');
  const options = { names: names.around({ ContactId: CONTACT }), digest, machines: true };

  it.each([
    ['<p>Bonjour <b>Rose</b>,</p>', '<p>Bonjour <b>Alex</b>,</p>'],
    ['<i>Bonjour</i> Rose', '<i>Bonjour</i> Alex'],
    ['Dear <b>Rose</b>', 'Dear <b>Alex</b>'],
    ['un appel de <b>Rose</b>.', 'un appel de <b>Alex</b>.'],
    ['Bonjour<i> Rose</i>', 'Bonjour<i> Alex</i>'],
  ])('is told by what stands beside it on its line: %s', (text, expected) => {
    expect(redactText(text, options)).toBe(expected);
    expect(redactShortText(text, options)).toBe(expected);
  });

  it.each(['une <b>Rose</b> rouge', 'Vin <b>Rose</b> 2026'])(
    'stays where its line says the word: %s',
    (text) => {
      expect(redactText(text, options)).toBe(text);
    },
  );
});

describe('RunNames, the people of a run in a text', () => {
  it.each([
    ['Spoke to Marie Dupont today', 'Spoke to Alex Ashbury today'],
    ['MARIE DUPONT called', 'Alex Ashbury called'],
    ['DUPONT Marie, by phone', 'Ashbury Alex, by phone'],
    ['Dupont, Marie', 'Ashbury, Alex'],
    ['marie dupont', 'Alex Ashbury'],
    ['Marie J. Dupont signed', 'Alex Ashbury signed'],
    ['Marie J Dupont signed', 'Alex Ashbury signed'],
    ['Marie\u00a0Dupont signed', 'Alex Ashbury signed'],
    ['(Marie Dupont)', '(Alex Ashbury)'],
    ["Marie Dupont's order", "Alex Ashbury's order"],
    ["l'avis de Marie Dupont, d'Anne et de Paul", "l'avis de Alex Ashbury, d'Anne et de Paul"],
    // As a verification reads it, though a sentence may end between two people.
    ['I saw Marie. Dupont called', 'I saw Alex. Ashbury called'],
    ['Marie Dupont/Marie Dupont', 'Alex Ashbury/Alex Ashbury'],
  ])('writes the name the run writes on the record: %s', (text, expected) => {
    expect(read(naming('Marie', 'Dupont'), text)).toBe(expected);
  });

  it.each([
    'Marie called',
    'Dupont called',
    'Mrs Dupontel called',
    'M. Dupont-Martin called',
    'Marie and Dupont',
    'Marie a dit Dupont',
    'Anne-Marie Dupont called',
    'Marie Dupont-Martin called',
    'Marie Dupontel called',
    'Marie Anne Dupont called',
    'marie.dupont2000',
    'https://example.com/marie/dupont?to=Marie%20Dupont',
  ])(
    'leaves a first or a last name alone in a record that points at no one, and a name that is not theirs: %s',
    (text) => {
      expect(read(naming('Marie', 'Dupont'), text)).toBe(text);
    },
  );

  it.each([
    ['marie_dupont', 'Alex_Ashbury'],
    ['Dupont_Marie', 'Ashbury_Alex'],
    ['Marie-Dupont', 'Alex-Ashbury'],
    ['DUPONT / Marie', 'Ashbury / Alex'],
    ['DUPONT - Marie', 'Ashbury - Alex'],
    ['dupont.marie', 'Ashbury.Alex'],
    [' [Marie|Dupont] ', ' [Alex|Ashbury] '],
  ])(
    'takes a text that is their name and nothing else, whatever stands between: %s',
    (text, expected) => {
      expect(read(naming('Marie', 'Dupont'), text)).toBe(expected);
    },
  );

  it('takes a text that is a name of two common words, and leaves the same words of a sentence', () => {
    const names = naming('Mark', 'Will');
    for (const text of ['mark will', 'Mark Will', 'MARK WILL']) {
      expect(read(names, text), text).toBe('Alex Ashbury');
    }
    expect(read(names, 'will mark')).toBe('Ashbury Alex');
    const compound = naming('Jean-Pierre', 'Lefèvre Dupré');
    expect(read(compound, 'lefevre_dupre_jean_pierre')).toBe('Ashbury_Alex');
    for (const text of [
      'mark will come',
      'we mark will',
      'mark will 2',
      'mark, will',
      'Will',
      'mark',
    ]) {
      expect(read(names, text), text).toBe(text === 'mark, will' ? 'Alex, Ashbury' : text);
    }
    // One of the two names, someone else's, a code that holds them, an address.
    const marie = naming('Marie', 'Dupont');
    for (const text of ['marie_durand', 'marie_dupont_2', 'marie__--__dupont', 'mariedupont']) {
      expect(read(marie, text), text).toBe(text);
    }
    expect(read(marie, 'www.marie-dupont.example')).toBe('www.marie-dupont.example');
  });

  it('leaves a first and a last name that are words, each alone', () => {
    const names = naming('Rose', 'Martin');
    names.addPerson({ id: OTHER, first: 'Paris', last: 'Garden' }, () => ({
      first: 'Sam',
      last: 'Birch',
    }));
    const text = 'A rose garden in Paris, the Martin account, Saint Martin, garden rose';
    expect(read(names, text)).toBe(text);
    expect(read(names, 'With Rose Martin, in Paris')).toBe('With Alex Ashbury, in Paris');
  });

  it('reads accents, compound names, particles and apostrophes however they are written', () => {
    expect(read(naming('Élodie', 'Lefèvre'), 'Vu ELODIE LEFEVRE')).toBe('Vu Alex Ashbury');
    expect(read(naming('Elodie', 'Lefevre'), 'Vu E\u0301lodie Lefe\u0300vre')).toBe(
      'Vu Alex Ashbury',
    );
    expect(read(naming('Jean-Pierre', 'de La Tour'), 'Vu Jean Pierre De la Tour')).toBe(
      'Vu Alex Ashbury',
    );
    expect(read(naming('Sean', "O'Brien"), 'With Sean O\u2019Brien')).toBe('With Alex Ashbury');
    expect(read(naming('Mary', 'St. John'), 'With Mary St. John.')).toBe('With Alex Ashbury.');
    expect(read(naming('Jürgen', 'Groß'), 'Mit Jürgen Gross')).toBe('Mit Alex Ashbury');
    expect(read(naming('Анна', 'Иванова'), 'Звонила Иванова Анна')).toBe('Звонила Ashbury Alex');
    expect(read(naming('Dr Marie', 'Dupont'), 'Dr Marie Dupont')).toBe('Dr Alex Ashbury');
  });

  it('takes a middle name between the two where it is theirs', () => {
    const names = naming('Marie', 'Dupont', undefined, 'Anne');
    expect(read(names, 'Marie Anne Dupont')).toBe('Alex Ashbury');
    expect(read(names, 'DUPONT Marie Anne')).toBe('Ashbury Alex');
    expect(read(names, 'Marie Claire Dupont')).toBe('Marie Claire Dupont');
  });

  it('reads the entities and the markup of a rich text, and keeps its tags', () => {
    const names = naming('Sean', "O'Brien");
    expect(
      redactText('<p title="Sean O&#39;Brien">Sean&nbsp;O&#39;Brien &amp; Sean</p>', {
        names: names.around({}),
        digest,
      }),
    ).toBe('<p title="Alex Ashbury">Alex Ashbury &amp; Alex</p>');
  });

  it('leaves an address that holds the name whole, replaced as an address', () => {
    const text = read(naming('Marie', 'Dupont'), 'marie.dupont@example.com, Marie Dupont');
    expect(text).toBe(`redacted-${'a'.repeat(8)}@example.invalid, Alex Ashbury`);
  });

  it('takes a last name right beside an address or a link that begins or ends with a name', () => {
    const names = naming('Marie', 'Dupont');
    const address = `redacted-${'a'.repeat(8)}@example.invalid`;
    for (const [text, written] of [
      ['Rappeler M. Dupont marie.dupont@acme.example', `Rappeler M. Ashbury ${address}`],
      ['marie.dupont@acme.example Dupont a rappelé', `${address} Ashbury a rappelé`],
      ['Dupont marie.dupont@acme.example', `Ashbury ${address}`],
      ['Dupont www.marie-dupont.example', 'Ashbury www.marie-dupont.example'],
    ]) {
      expect(read(names, text, { ContactId: CONTACT }), text).toBe(written);
    }
  });

  it.each([
    ['Service', 'Client', 'Appeler le service client'],
    ['Main', 'Contact', 'the main contact is out'],
    ['M.', 'Dupont', 'M Dupond called, Dupont called'],
    ['Unknown', 'Unknown', 'unknown unknown'],
    ['Will', 'Price', 'we will price this tomorrow'],
    ['Plan', 'B', 'our plan B'],
  ])('looks for no "%s %s", which any text says', (first, last, text) => {
    expect(read(naming(first, last), text)).toBe(text);
  });

  it('looks for a first name that is a verb with its capitals', () => {
    expect(read(naming('Will', 'Price'), 'Will Price called')).toBe('Alex Ashbury called');
  });

  it('reads a last name that is a verb, in lower case after a first name with its capital, as the verb', () => {
    const names = naming('Rose', 'Waters');
    const text = 'Rose waters the garden';
    expect(read(names, text)).toBe(text);
    expect(read(names, 'Rose Waters, ROSE WATERS, rose waters, WATERS Rose')).toBe(
      'Alex Ashbury, Alex Ashbury, Alex Ashbury, Ashbury Alex',
    );
    // One that is no verb is hers, typed in haste.
    expect(read(naming('Marie', 'Dupont'), 'Marie dupont called')).toBe('Alex Ashbury called');
  });

  it.each([
    'the waters rose',
    'the Waters rose',
    'when rose waters the garden',
    'The waters rose by 3 cm, and the site was closed',
    'When waters rose in May, we moved the stock',
    'Two bottles of rose waters',
  ])(
    'leaves two words a sentence says, but in a text about the person they also name: %s',
    (text) => {
      const names = naming('Rose', 'Waters');
      expect(read(names, text)).toBe(text);
      expect(read(names, text, { ContactId: OTHER })).toBe(text);
      for (const about of [{ Id: CONTACT }, { ContactId: CONTACT }]) {
        expect(read(names, text, about)).toMatch(/Alex Ashbury|Ashbury Alex/);
      }
      // For someone to read: they may be her name all the same.
      const [doubt] = names.doubtsIn(text);
      expect(text.slice(doubt.start, doubt.end)).toMatch(/^(?:rose waters|waters rose)$/i);
    },
  );

  it.each([
    'rose waters',
    'rose waters a appelé',
    'vu rose waters hier, elle rappelle demain',
    'call rose waters back',
    'told rose waters the file is closed',
    'close the rose waters file',
    'waters rose a appelé',
    'waters, rose : voir lundi',
    'Rose waters a appelé',
    'Vu avec rose waters hier',
    'Quote for rose waters, call tomorrow',
    'John and rose waters agreed',
    'Attendees: John Smith, rose waters, Paul Roy',
    'Close the rose waters file',
    'Customer waters rose complained',
    'Vu WATERS rose au comptoir',
    'THE CLIENT ROSE WATERS CALLED',
    'if rose waters the buyer calls, say yes',
    'When rose waters her lawyer wrote',
    'Attendees: John Smith, waters rose, Paul Roy',
    'Quote sent to customer waters rose.',
    'New customer waters rose',
    'Meeting: Paul Roy and waters rose',
    'Saw waters rose today',
    'Rose waters, directrice',
    'Rose waters from Acme',
    'Vu avec Rose waters',
  ])('finds the same two words typed for their name, whoever the text is about: %s', (text) => {
    const names = naming('Rose', 'Waters');
    const found = text
      .replace(/rose waters/i, 'Alex Ashbury')
      .replace(/waters(,?) rose/i, 'Ashbury$1 Alex');
    for (const about of [{}, { ContactId: OTHER }, { ContactId: CONTACT }]) {
      expect(read(names, text, about)).toBe(found);
    }
  });

  it.each([
    ['Heather', 'Brooks', 'when heather brooks the manager called, we agreed'],
    ['Heather', 'Brooks', 'If heather brooks the new buyer calls, tell her yes'],
    ['John', 'Wells', 'when john wells the new buyer calls, say yes'],
    ['Paul', 'Banks', 'if paul banks the owner calls'],
    ['Marie', 'Parks', 'if marie parks the lawyer writes again'],
    ['Sandy', 'Fields', 'Complaint against sandy fields'],
    ['Sandy', 'Fields', 'Meeting between sandy fields and John Smith'],
    ['Crystal', 'Waters', 'dispute between crystal waters and acme'],
    ['Clay', 'Banks', 'Complaint against clay banks'],
    ['Glen', 'Walls', 'mediation between glen walls and Paul Roy'],
    ['Rose', 'Banks', 'Order of banks rose, Paris'],
  ])(
    'finds a name typed in haste that may be a verb or a place: %s %s, %s',
    (first, last, text) => {
      const found = text
        .replace(new RegExp(`${first} ${last}`, 'i'), 'Alex Ashbury')
        .replace(new RegExp(`${last} ${first}`, 'i'), 'Ashbury Alex');
      for (const about of [{}, { ContactId: OTHER }, { ContactId: CONTACT }]) {
        expect(read(naming(first, last), text, about)).toBe(found);
      }
    },
  );

  it.each([
    ['Paul', 'Marks', 'The call from Paul marks the start'],
    ['Rose', 'Fields', 'Email from Rose fields the same question'],
    ['Marie', 'Works', 'The meeting with Marie works for me'],
    ['Paul', 'Fields', 'Paul fields calls from customers'],
    ['Rose', 'Waters', 'These are the plants Rose waters.'],
    ['May', 'Rains', 'The rains may flood the site'],
  ])(
    'leaves what someone or something does, but in a text about the person, and says it may be their name: %s %s, %s',
    (first, last, text) => {
      const names = naming(first, last);
      expect(read(names, text, { ContactId: OTHER })).toBe(text);
      expect(names.doubtsIn(text)).toHaveLength(1);
      expect(read(names, text, { ContactId: CONTACT })).toMatch(/Alex Ashbury|Ashbury Alex/);
    },
  );

  it('finds a last name put first before a first name that is a verb, wherever no thing is said to do it', () => {
    for (const about of [{ ContactId: OTHER }, { ContactId: CONTACT }]) {
      expect(read(naming('May', 'Rains'), 'vu rains may hier', about)).toBe('vu Ashbury Alex hier');
      expect(read(naming('May', 'Rains'), 'close the rains may account', about)).toBe(
        'close the Ashbury Alex account',
      );
    }
  });

  it('reads two such words on their line where a tag of a rich text cuts it', () => {
    const names = naming('Rose', 'Waters');
    for (const text of [
      '<p>the waters rose</p>',
      '<p>When the waters rose<br>we left</p>',
      '<p>The waters rose&nbsp;by 3 cm</p>',
      '<p>The <b>waters rose by 3 cm</b></p>',
      '<p><b>When rose waters</b> the garden</p>',
    ]) {
      expect(redactText(text, { names: names.around({}), digest }), text).toBe(text);
    }
    for (const [text, written] of [
      ['<p><b>The waters rose</b> file</p>', '<p><b>The Ashbury Alex</b> file</p>'],
      ['<p>Customer <b>waters rose by</b> 3 cm</p>', '<p>Customer <b>Ashbury Alex by</b> 3 cm</p>'],
      ['<p>The buyer, <i>Rose waters</i></p>', '<p>The buyer, <i>Alex Ashbury</i></p>'],
    ]) {
      expect(redactText(text, { names: names.around({}), digest }), text).toBe(written);
    }
  });

  it('writes what the run writes: one name where it empties the other, a token where it empties both', () => {
    expect(read(naming('Marie', 'Dupont', { first: null, last: 'X1' }), 'Marie Dupont')).toBe('X1');
    expect(read(naming('Marie', 'Dupont', { first: null, last: '' }), 'Marie Dupont')).toBe(
      '[REDACTED]',
    );
  });

  it('keeps no one the run writes as read, nor someone with no last name', () => {
    const names = naming('Marie', 'Dupont', { first: 'Marie', last: 'Dupont' });
    names.addPerson({ id: OTHER, first: null, last: 'Dupont' }, () => ({
      first: '',
      last: 'Dupont',
    }));
    names.addPerson({ id: CASE, first: 'Marie', last: null }, () => ({ first: '', last: '' }));
    names.addPerson({ id: ACCOUNT, first: null, last: 'X' }, () => ({ first: '', last: '' }));
    expect(names.size).toBe(0);
    expect(names.empty).toBe(true);
  });

  it('writes, of two people of one name, the one the record points at', () => {
    const names = naming('Marie', 'Dupont');
    names.addPerson({ id: OTHER, first: 'Marie', last: 'DUPONT' }, () => ({
      first: 'Sam',
      last: 'Birch',
    }));
    expect(read(names, 'Marie Dupont')).toBe('Alex Ashbury');
    // By an id of fifteen characters as well as of eighteen.
    expect(read(names, 'Marie Dupont', { ContactId: OTHER.slice(0, 15) })).toBe('Sam Birch');
    expect(read(names, 'Marie Dupont', { Id: OTHER })).toBe('Sam Birch');
  });

  it('reads a first name that is one initial as an initial', () => {
    expect(read(naming('J.', 'Dupont'), 'J. Dupont, J Dupont')).toBe('Alex Ashbury, Alex Ashbury');
    expect(read(naming('A', 'Martin'), "il y a Martin qui t'attend")).toBe(
      "il y a Martin qui t'attend",
    );
  });

  it('keeps one of the names a field holds whole, and none where a person holds it', () => {
    const names = naming('Marie', 'Dupont');
    names.addWhole(CASE, 'Marie DUPONT', () => 'fake_1');
    names.addWhole(CASE, 'Paul Durand', () => 'fake_2');
    names.addWhole(OTHER, 'Paul Durand', () => 'fake_3');
    expect(names.size).toBe(2);
    expect(read(names, 'Marie Dupont, Paul Durand')).toBe('Alex Ashbury, fake_2');
  });

  it('takes a name one field holds whole, in either order', () => {
    const names = new RunNames();
    names.addWhole(CASE, 'Jean-Pierre Martin', () => 'fake_1');
    names.addWhole(OTHER, 'Durand, Paul', () => null);
    names.addWhole(CONTACT, 'Support', () => 'fake_2');
    expect(names.size).toBe(2);
    expect(read(names, 'MARTIN Jean-Pierre, Durand, Paul and support')).toBe(
      'fake_1, [REDACTED] and support',
    );
  });

  it('writes the name held on the record of someone else as the one of the person’s own record, taken before it or after', () => {
    const elsewhere = { isNamedThere: true };
    for (const isFirst of [true, false]) {
      const names = new RunNames();
      const assistant = (): void => {
        names.addWhole(CASE, 'Victor Perrin', () => 'fake_1', elsewhere);
      };
      if (isFirst) assistant();
      names.addPerson({ id: OTHER, first: 'Victor', last: 'Perrin' }, () => ({
        first: 'Alex',
        last: 'Ashbury',
      }));
      if (!isFirst) assistant();
      for (const about of [{}, { Id: CASE }, { WhoId: OTHER }]) {
        expect(read(names, 'Victor Perrin, Mr Perrin', about)).toBe('Alex Ashbury, Mr Ashbury');
      }
      // Alone on the record that names them, and nowhere else.
      expect(read(names, 'Ask Victor, then V. Perrin', { Id: CASE })).toBe(
        'Ask Alex, then A. Ashbury',
      );
      expect(read(names, 'Ask Victor about it')).toBe('Ask Victor about it');
    }
  });

  it('keeps the name held on the record of someone else as it is written there where the run takes no record of theirs', () => {
    const names = new RunNames();
    const elsewhere = { isNamedThere: true };
    names.addWhole(CASE, 'Perrin, Victor', () => 'Ashbury, Alex', elsewhere);
    names.addWhole(OTHER, 'Victor Perrin', () => 'Sam Birch', elsewhere);
    expect(read(names, 'Victor Perrin; Perrin, Victor; Mr Perrin')).toBe(
      'Alex Ashbury; Ashbury, Alex; Mr Ashbury',
    );
    expect(read(names, 'Ask Victor', { Id: CASE })).toBe('Ask Alex');
  });

  it('looks for a first name alone in the texts of the records that point at its person', () => {
    const names = naming('Marie', 'Dupont');
    const task = { Id: '00T000000000001AAA', WhoId: CONTACT };
    expect(read(names, 'Rappeler Marie demain', task)).toBe('Rappeler Alex demain');
    expect(read(names, 'Marie, puis Marie Dupont', task)).toBe('Alex, puis Alex Ashbury');
    expect(read(names, 'Vu MARIE', { Id: CONTACT.slice(0, 15) })).toBe('Vu Alex');
    // In a record about someone else, or about no one, it says nothing of her.
    for (const about of [{ WhoId: OTHER }, {}]) {
      expect(read(names, 'Rappeler Marie demain', about)).toBe('Rappeler Marie demain');
    }
    // What says another thing, an address and a link stay.
    for (const text of [
      'elle se marie demain',
      'Rappeler Jean-Marie, Marie-Claude',
      'Livraison à Sainte-Marie',
      'https://example.com/?for=Marie',
    ]) {
      expect(read(names, text, task), text).toBe(text);
    }
    const dean = naming('Dean', 'Martinez');
    expect(read(dean, 'Dean of Students', task)).toBe('Dean of Students');
    expect(read(dean, 'Dean called about the quote', task)).toBe('Alex called about the quote');
    // A first name that is a word as well stays on a record about someone else.
    for (const text of ['Dean of Students', 'Dean called about the quote', 'call dean back']) {
      expect(read(dean, text, { WhoId: OTHER }), text).toBe(text);
    }
    expect(read(naming('Rémi', 'Roy'), 'Rémi a appelé', task)).toBe('Alex a appelé');
    expect(read(naming('Élodie', 'Roy'), "l'appel d'Elodie", task)).toBe("l'appel d'Alex");
    expect(read(naming('Jean-Pierre', 'Roy'), 'Voir Jean Pierre', task)).toBe('Voir Alex');
    // Copied as read, or emptied, as the run writes it on their record.
    expect(
      read(naming('Marie', 'Dupont', { first: 'Marie', last: 'Ashbury' }), 'Vu Marie', task),
    ).toBe('Vu Marie');
    expect(
      read(naming('Marie', 'Dupont', { first: null, last: 'Ashbury' }), 'Vu Marie', task),
    ).toBe('Vu [REDACTED]');
    // What a first name field holds for want of one.
    expect(read(naming('Service Client', 'Dupont'), 'Service Client fermé', task)).toBe(
      'Service Client fermé',
    );
  });

  it('follows a first name through a text that has named its person, in lower case too', () => {
    const task = { Id: '00T000000000001AAA', WhoId: CONTACT };
    const remi = naming('Rémi', 'Lefèvre');
    expect(read(remi, 'Spoke with Rémi. Close the rémi file.', task)).toBe(
      'Spoke with Alex. Close the Alex file.',
    );
    expect(read(remi, 'Dossier rémi : vu avec Rémi, remi rappelle', task)).toBe(
      'Dossier Alex : vu avec Alex, Alex rappelle',
    );
    expect(read(remi, 'rémi 06, Rémi Lefèvre', task)).toBe('Alex 06, Alex Ashbury');
    // Named in full, by a text about someone else too; not named, no one there.
    expect(read(remi, 'Rémi Lefèvre called. Rémi said: close the rémi file.')).toBe(
      'Alex Ashbury called. Alex said: close the Alex file.',
    );
    expect(read(remi, 'Close the rémi file.', task)).toBe('Close the rémi file.');
    expect(read(naming('Rose', 'Dupont'), 'Spoke with Rose. Close the rose file.', task)).toBe(
      'Spoke with Alex. Close the Alex file.',
    );
    expect(read(naming('Sam', 'Dupont'), 'Sam called. Close the sam file.', task)).toBe(
      'Alex called. Close the Alex file.',
    );
  });

  it.each([
    ['Hope', 'Spoke with Hope. Close the hope file, close the Hope file.'],
    ['Claire', 'Vu avec Claire. claire préfère le mail, colis de claire'],
    ['Clément', 'Vu avec Clément. clément préfère le mail'],
    ['Sue', 'Spoke with Sue. sue prefers mail, sue is late'],
    ['Mark', 'Spoke with Mark. mark prefers mail, the mark file'],
    ['Drew', 'Spoke with Drew. parcel of drew'],
    ['Rose', 'Spoke with Rose. Close the rose file.'],
  ])(
    'follows a first name that is a word too where nothing beside it says the word: %s',
    (first, text) => {
      const names = naming(first, 'Lefèvre');
      const task = { Id: '00T000000000001AAA', WhoId: CONTACT };
      expect(read(names, text, task)).toBe(text.replace(new RegExp(first, 'gi'), 'Alex'));
      // On a record about someone else, the full name alone says who it is.
      expect(read(names, text)).toBe(text);
    },
  );

  it.each([
    ['Paris', 'Dupont', 'Livraison à paris lundi, livraison paris'],
    ['France', 'Martin', 'livré en france demain, la france'],
    ['Nancy', 'Durand', 'Livraison à Nancy, livraison à nancy'],
    ['Max', 'Dupont', 'max amount 3000, 10 users max'],
    ['Rich', 'Dupont', 'rich text field'],
    ['Frank', 'Dupont', 'frank discussion'],
    ['Faith', 'Dupont', 'in good faith'],
    ['Pierre', 'Dupont', 'mur en pierre'],
    ['Marine', 'Dupont', 'bleu marine'],
    ['Rose', 'Dupont', 'papier rose'],
    ['Luz', 'Gomez', 'la factura de luz'],
    ['Ernst', 'Müller', 'Das ist ernst gemeint'],
    ['Franco', 'Rossi', 'livraison franco de port'],
  ])(
    'leaves the town and the word %s also is, whoever the record is about',
    (first, last, text) => {
      const names = naming(first, last);
      const whole = `Vu avec ${first} ${last}. ${text}`;
      const left = `Vu avec Alex Ashbury. ${text}`;
      expect(read(names, whole)).toBe(left);
      expect(read(names, whole, { WhoId: CONTACT })).toBe(left);
    },
  );

  it('follows a town and a word beside what says someone, whoever the record is about', () => {
    expect(read(naming('Nancy', 'Durand'), 'Nancy Durand: nancy called, rappeler nancy')).toBe(
      'Alex Ashbury: Alex called, rappeler Alex',
    );
    expect(read(naming('Rose', 'Durand'), 'Rose Durand: vu avec rose, call rose back')).toBe(
      'Alex Ashbury: vu avec Alex, call Alex back',
    );
  });

  it('cuts no "don\'t" for a contact named Don', () => {
    const text = "Don called. Don't forget, and don't call back.";
    expect(read(naming('Don', 'Lefèvre'), text, { WhoId: CONTACT })).toBe(
      "Alex called. Don't forget, and don't call back.",
    );
  });

  it('follows it from one paragraph of a rich text to another', () => {
    const names = naming('Rémi', 'Lefèvre').around({ WhoId: CONTACT });
    expect(
      redactText('<p>Close the rémi file.</p><p>Spoke with <b>Rémi</b>.</p>', { names, digest }),
    ).toBe('<p>Close the Alex file.</p><p>Spoke with <b>Alex</b>.</p>');
  });

  it.each([
    ['Marie', 'Vu avec Marie. Elle se marie demain, il est marié, anne-marie, sainte-marie.'],
    ['Claire', 'Appel de Claire. La situation est claire.'],
    ['Aimé', 'Aimé a appelé. Il aime le produit.'],
    ['Rose', 'Spoke with Rose. She waters the rose garden, un rosé, la rose blanche.'],
    ['Pierre', 'Vu avec Pierre. Pose de la pierre, une pierre blanche.'],
    ['Will', 'Will called. The order will ship Monday, she will call.'],
    ['Mark', 'Call Mark. Please mark as done, then mark the case.'],
    ['Grant', 'Grant called. The grant request is pending.'],
    ['May', 'May called. It may be late.'],
    ['Frank', 'Call Frank. To be frank, 3 frank units.'],
    ['Miles', 'Miles called. 20 miles away.'],
    ['Max', 'Max called. max 3 users, max power.'],
    ['June', 'June called. Due in june.'],
    ['Page', 'Page called. See page 3 and the page.'],
    ['Clara', 'Clara llamó. La respuesta es clara.'],
    ['Juste', 'Appeler Juste. Il est juste en retard.'],
  ])('leaves the word a first name also is, once the text has named %s', (first, text) => {
    const written = read(naming(first, 'Lefèvre'), text, { WhoId: CONTACT });
    expect(written).toBe(text.replace(first, 'Alex'));
  });

  it('follows no word of a tool a message was signed with', () => {
    const names = new RunNames();
    names.addSender([CASE], 'Microsoft Teams', () => 'fake_1', 'noreply@teams.example');
    expect(read(names, 'Microsoft Teams beside Microsoft Office', { Id: CASE })).toBe(
      'fake_1 beside Microsoft Office',
    );
  });

  it('looks for another first name of someone it holds, beside their last name and alone, and counts them once', () => {
    const names = naming('Elisabeth', 'Dupont');
    names.addPerson({ id: CONTACT, first: 'Lise', last: 'Dupont', other: true }, () => ({
      first: 'Sam',
      last: 'Ashbury',
    }));
    expect(names.size).toBe(1);
    const task = { WhoId: CONTACT };
    expect(read(names, 'Lise Dupont, DUPONT Elisabeth')).toBe('Sam Ashbury, Ashbury Alex');
    expect(read(names, 'Rappeler Lise, puis Elisabeth', task)).toBe('Rappeler Sam, puis Alex');
    expect(read(names, 'Rappeler Lise')).toBe('Rappeler Lise');
  });

  it('looks for the first name alone of whoever wrote in, where their address says the name is theirs', () => {
    const names = new RunNames();
    const written = (): string => 'Alex Ashbury';
    names.addSender([CASE], 'Zoe Bell', written, 'zoe.bell@example.com');
    names.addSender([OTHER], 'Microsoft Teams', written, 'noreply@teams.example');
    expect(read(names, 'Zoe cannot sign in', { Id: CASE })).toBe('Alex cannot sign in');
    expect(read(names, 'Zoe cannot sign in', { Id: CONTACT })).toBe('Zoe cannot sign in');
    expect(read(names, 'Install Microsoft Office', { ParentId: OTHER })).toBe(
      'Install Microsoft Office',
    );
  });

  it('looks for the name whoever wrote in gave in the texts about the message alone', () => {
    const names = new RunNames();
    const EMAIL = '02s000000000001AAA';
    names.addSender([CASE, null], 'Microsoft Teams', () => 'fake_1');
    names.addSender([EMAIL, CASE, 'thread'], 'Rosalie Marchand', () => 'fake_2');
    const text = 'Install Microsoft Teams, asks MARCHAND Rosalie';
    const about = 'Install fake_1, asks fake_2';

    expect(read(names, text)).toBe(text);
    expect(read(names, text, { Id: '500000000000009AAA' })).toBe(text);
    for (const record of [{ Id: CASE }, { ParentId: CASE }, { WhatId: CASE.slice(0, 15) }]) {
      expect(read(names, text, record)).toBe(about);
    }
    expect(read(names, text, { Id: EMAIL })).toBe('Install Microsoft Teams, asks fake_2');
    expect(names.size).toBe(2);
  });

  it('looks in any text for a sender whose address says the name is theirs, and counts the others', () => {
    const names = new RunNames();
    names.addSender([CASE], 'Zoé Bell', () => 'fake_1', 'zoe.bell@mail.example');
    names.addSender([CASE], 'Jörg Müller', () => 'fake_2', 'joerg.mueller@mail.example');
    names.addSender([CASE], 'Microsoft Teams', () => 'fake_3', 'noreply@teams.example');
    names.addSender([CASE], 'Rosalie Marchand', () => 'fake_4', 'contact@mail.example');
    const text = 'BELL Zoe, Jörg Müller and Rosalie Marchand on Microsoft Teams';

    expect(read(names, text)).toBe('fake_1, fake_2 and Rosalie Marchand on Microsoft Teams');
    expect(read(names, text, { Id: CASE })).toBe('fake_1, fake_2 and fake_4 on fake_3');
    expect([names.size, names.sendersApart]).toEqual([4, 2]);

    // The same name again, with the address that says it is theirs this time.
    names.addSender([OTHER], 'Rosalie Marchand', () => 'fake_4', 'marchand.r.rosalie@mail.example');
    expect(read(names, 'Rosalie Marchand')).toBe('fake_4');
    expect([names.size, names.sendersApart]).toEqual([4, 1]);
  });

  it('writes, of a sender someone has a record as, what the run writes there, read before or after', () => {
    const names = new RunNames();
    names.addSender([CASE], 'Marie Dupont', () => 'fake_1', 'marie.dupont@mail.example');
    expect(read(names, 'Marie Dupont')).toBe('fake_1');
    for (const id of [CONTACT, OTHER]) {
      names.addPerson({ id, first: 'Marie', last: 'Dupont' }, () => ({
        first: 'Alex',
        last: id === CONTACT ? 'Ashbury' : 'Birch',
      }));
    }
    expect(read(names, 'Marie Dupont')).toBe('Alex Ashbury');
    expect(read(names, 'Marie Dupont', { ContactId: OTHER })).toBe('Alex Birch');
  });

  it('gives one first name to a contact who wrote in themselves, whichever lookup of the record comes first', () => {
    const marie = (names: RunNames): void =>
      names.addPerson({ id: CONTACT, first: 'Marie', last: 'Dupont' }, () => ({
        first: 'Alex',
        last: 'Ashbury',
      }));
    const wrote = (names: RunNames): void =>
      names.addSender([CASE], 'Marie Dupont', () => 'Riley Fox', 'marie.dupont@mail.example');
    const text = 'Marie Dupont a écrit. Rappeler Marie demain.';
    for (const take of [
      [marie, wrote],
      [wrote, marie],
    ]) {
      const names = new RunNames();
      for (const each of take) each(names);
      for (const record of [
        { Id: CASE, ContactId: CONTACT },
        { ContactId: CONTACT, Id: CASE },
        // The case points at no contact: her full name is still the one of her record.
        { Id: CASE },
        { ParentId: CASE },
      ]) {
        expect(read(names, text, record)).toBe('Alex Ashbury a écrit. Rappeler Alex demain.');
        // The form's own field, which its case is read for beside them.
        const known = [{ original: 'Marie Dupont', masked: 'Riley Fox', field: 'SuppliedName' }];
        for (const redact of [redactText, redactShortText]) {
          expect(redact(text, { known, names: names.around(record), digest })).toBe(
            'Alex Ashbury a écrit. Rappeler Alex demain.',
          );
        }
      }
    }
  });

  it('takes a first name alone for the contact of the record before whoever wrote in under the same one', () => {
    const names = naming('Marie', 'Dupont');
    names.addSender([CASE], 'Marie Bell', () => 'Riley Fox', 'marie.bell@mail.example');

    expect(read(names, 'Marie Bell, puis Marie', { Id: CASE, ContactId: CONTACT })).toBe(
      'Riley Fox, puis Alex',
    );
    expect(read(names, 'Marie Bell, puis Marie', { Id: CASE })).toBe('Riley Fox, puis Riley');
  });

  it('says it left people or companies out where more records were left unread than it reads', () => {
    const names = new RunNames();
    names.leftOut({ whole: [] });
    expect(names.past).toEqual({});
    names.leftOut({ whole: ['SuppliedName'], company: 'SuppliedCompany' });
    expect(names.past).toEqual({ people: true, companies: true });
  });

  it('writes the name of someone it holds a record of, before the one a sender gave', () => {
    const names = naming('Marie', 'Dupont');
    names.addSender([CASE], 'Marie Dupont', () => 'fake_1');
    expect(read(names, 'Marie Dupont', { Id: CASE })).toBe('Alex Ashbury');
  });

  it('asks what the run writes for a sender once, and stops at its bound', () => {
    const names = new RunNames(1);
    let asked = 0;
    const written = (): string => `fake_${++asked}`;
    names.addSender([CASE], 'Paul Durand', written);
    names.addSender([CASE], 'Paul Durand', written);
    expect([asked, names.size, names.past]).toEqual([1, 1, {}]);
    names.addSender([CASE], 'Rosalie Marchand', written);
    expect([asked, names.past]).toEqual([1, { people: true }]);
    expect(read(names, 'Paul Durand, Rosalie Marchand', { Id: CASE })).toBe(
      'fake_1, Rosalie Marchand',
    );
  });

  it('asks what the run writes once for each person', () => {
    const names = new RunNames();
    let asked = 0;
    const written = (): NameWritten => ({ first: `F${++asked}`, last: 'L' });
    for (let time = 0; time < 3; time++) {
      names.addPerson({ id: CONTACT, first: 'Marie', last: 'Dupont' }, written);
    }
    expect(asked).toBe(1);
  });

  it('stops at its bound, and says so', () => {
    const names = new RunNames(1);
    names.addPerson({ id: CONTACT, first: 'Marie', last: 'Dupont' }, () => ({
      first: 'Alex',
      last: 'Ashbury',
    }));
    expect(names.past).toEqual({});
    expect(names.room).toBe(0);
    names.addPerson({ id: OTHER, first: 'Paul', last: 'Durand' }, () => ({
      first: 'Sam',
      last: 'Birch',
    }));
    expect(names.past).toEqual({ people: true });
    expect(read(names, 'Marie Dupont, Paul Durand')).toBe('Alex Ashbury, Paul Durand');
  });
});

describe('RunNames, two names in a row', () => {
  /** Pierre and Marie Waters, Marie and Paul Martin, Will Rose, each written with names of their own. */
  function people(): RunNames {
    const names = new RunNames();
    const lasts: Record<string, string> = {
      Waters: 'Ashfield',
      Martin: 'Hartley',
      Rose: 'Penrose',
    };
    const firsts: Record<string, string> = {
      Pierre: 'Alex',
      Marie: 'Robin',
      Paul: 'Casey',
      Will: 'Drew',
    };
    for (const [n, name] of [
      'Pierre Waters',
      'Marie Waters',
      'Marie Martin',
      'Paul Martin',
      'Will Rose',
    ].entries()) {
      const [first, last] = name.split(' ') as [string, string];
      names.addPerson({ id: `00300000000001${n}AAA`, first, last }, () => ({
        first: firsts[first]!,
        last: lasts[last]!,
      }));
    }
    return names;
  }

  it.each([
    // A line that ends on the last name of the one the next line names.
    ['Bonjour Waters\nPierre Waters', 'Bonjour Ashfield\nAlex Ashfield'],
    ['Bonjour Waters\nPierre Waters\nBuyer', 'Bonjour Ashfield\nAlex Ashfield\nBuyer'],
    ['Marie Waters Marie', 'Robin Ashfield Robin'],
    ['Will\nROSE WILL', 'Drew\nPenrose Drew'],
    // A first name between two last names it goes with: either may be its own, and none stays.
    ['Seen with Waters\nMarie Martin', 'Seen with Ashfield\nRobin Hartley'],
    ['Waters, Marie Martin', 'Ashfield, Robin Hartley'],
    ['WATERS Marie Martin called', 'Ashfield Robin Hartley called'],
    ['Waters, Marie M. Martin called', 'Ashfield, Robin M. Hartley called'],
    ['Seen with Waters\nPaul Martin', 'Seen with Waters\nCasey Hartley'],
    ['Pierre Waters\nMarie Martin', 'Alex Ashfield\nRobin Hartley'],
    ['MARTIN Marie\nPaul Martin', 'Hartley Robin\nCasey Hartley'],
    // A list, a last name first: the next line begins by that of another, who may have the same first name.
    ['Waters, Marie\nMartin, Marie', 'Ashfield, Robin\nHartley, Robin'],
    ['Martin, Marie\nWaters, Pierre', 'Hartley, Robin\nAshfield, Alex'],
    ['Waters\nMarie\nMartin\nPaul', 'Ashfield\nRobin\nHartley\nCasey'],
    ['Waters, Marie MARTIN Paul', 'Ashfield, Robin Hartley Casey'],
    ['Waters, Marie Martin, Paul', 'Ashfield, Robin Hartley, Casey'],
    // The full name of someone else right after a last name with its title.
    ['Mme Waters Paul Martin', 'Mme Ashfield Casey Hartley'],
    ['Mme Waters\u00a0MARTIN Paul', 'Mme Ashfield\u00a0Hartley Casey'],
  ])(
    'replaces what is said again right after a name, and the name a line says: %j',
    (text, out) => {
      expect(read(people(), text)).toBe(out);
    },
  );

  it.each([
    ['Will Rose. Will you call back?', 'Drew Penrose. Will you call back?'],
    ['Will Rose will call back', 'Drew Penrose will call back'],
    ['Pierre Waters waters the plants', 'Alex Ashfield waters the plants'],
    ['WATERS PIERRE-MARIE', 'WATERS PIERRE-MARIE'],
    ['Waters, Marie', 'Ashfield, Robin'],
    ['Waters\nMarie', 'Ashfield\nRobin'],
    ['Mme Waters Tor', 'Mme Ashfield [REDACTED]'],
    ['Mme Waters Paul', 'Mme Ashfield [REDACTED]'],
    // The first name of someone else, whom nobody of the run is.
    ['Pierre Waters\nWaters Fourcade called', 'Alex Ashfield\nWaters Fourcade called'],
    ['Paul Martin\nMartin Fourcade called', 'Casey Hartley\nMartin Fourcade called'],
  ])('leaves a word that says something else after a name: %j', (text, out) => {
    expect(read(people(), text)).toBe(out);
  });

  /** People whose last name is a word a line begins by. */
  function wordsToo(): RunNames {
    const names = new RunNames();
    for (const [n, [first, last]] of [
      ['Anne', 'Petit'],
      ['Grace', 'May'],
      ['Will', 'Young'],
      ['Rose', 'Long'],
      ['Rose', 'Waters'],
      ['Ana', 'Garcia Lopez'],
    ].entries()) {
      names.addPerson({ id: `00300000000002${n}AAA`, first, last }, () => ({
        first: 'Robin',
        last: 'Hale',
      }));
    }
    return names;
  }

  it.each([
    ['Cordialement,\nAnne Petit\nPetit rappel : demain', 'Petit rappel : demain'],
    ['Anne Petit\nPetit déjeuner à 8 h', 'Petit déjeuner à 8 h'],
    ['Grace May\nMay 12: call back', 'May 12: call back'],
    ['Grace May\nMay I ask a question?', 'May I ask a question?'],
    ['Will Young\nYoung people are invited', 'Young people are invited'],
    ['Rose Long\nLong term plan', 'Long term plan'],
    ['Client: PETIT Anne Petit colis à livrer', 'Petit colis à livrer'],
  ])('leaves the word a line goes on with, which is a last name too: %j', (text, rest) => {
    const said = read(wordsToo(), text);
    expect(said).toMatch(/Robin|Hale/);
    expect(said.endsWith(rest)).toBe(true);
  });

  it.each([
    ['Bonjour Waters\nRose Waters', 'Bonjour Hale\nRobin Hale'],
    ['WATERS Rose Waters', 'Hale Robin Hale'],
    // Another name goes on after it.
    ['Mme Waters Rose Waters Anne Petit', 'Mme Hale Robin Hale Robin Hale'],
    ['Waters Rose Waters Fourcade', 'Hale Robin Hale Fourcade'],
    ['Garcia Lopez\nGARCIA LOPEZ ANA', 'Hale\nHale Robin'],
  ])('replaces a last name said on both sides of the first: %j', (text, out) => {
    expect(read(wordsToo(), text)).toBe(out);
  });
});

describe('RunNames, the companies a record is tied to', () => {
  function acme(name = 'Acme'): RunNames {
    const names = new RunNames();
    names.addCompany(ACCOUNT, name, () => 'fake_ab12');
    return names;
  }

  it('writes the name of the account the record points at', () => {
    expect(read(acme(), 'Acme - Renewal', { AccountId: ACCOUNT })).toBe('fake_ab12 - Renewal');
  });

  it('leaves the name of a company the record is not tied to', () => {
    const names = acme('Orange');
    expect(read(names, 'Orange juice for the team')).toBe('Orange juice for the team');
    expect(read(names, 'Orange, renewal', { AccountId: ACCOUNT })).toBe('fake_ab12, renewal');
  });

  it('follows a record to the company of the one it points at', () => {
    const names = acme();
    names.tie({ Id: CASE, AccountId: ACCOUNT });
    expect(read(names, 'Acme called', { ParentId: CASE })).toBe('fake_ab12 called');
  });

  it('finds it without its legal form, in the texts of the records tied to it and its own', () => {
    const names = acme('Lumiere Fictive SAS');
    names.tie({ Id: CASE, AccountId: ACCOUNT });
    const text = 'Lumiere Fictive - renewal, Lumiere Fictive SAS, Lumiere Fictive (S.A.S.)';
    for (const record of [{ AccountId: ACCOUNT }, { ParentId: CASE }, { Id: ACCOUNT }]) {
      expect(read(names, text, record)).toBe('fake_ab12 - renewal, fake_ab12, fake_ab12');
    }
    expect(read(names, text)).toBe(text);
    // Its capitals say it is the name, or, in a run that anonymizes
    // everything, a text all in capitals.
    const typed = 'une lumiere fictive, LUMIERE FICTIVE';
    expect(read(names, typed, { AccountId: ACCOUNT })).toBe(typed);
    const everything = { names: names.around({ AccountId: ACCOUNT }), digest, machines: true };
    expect(redactText(typed, everything)).toBe('une lumiere fictive, fake_ab12');
  });

  it.each([
    ['Orange SA', 'an orange box, Orange box'],
    ['Total SE', 'Total 1 200 EUR'],
    ['Air SAS', 'Air filter'],
    ['New Order Ltd', 'New Order 4521'],
  ])('leaves a word any text says though %s is named by it', (name, text) => {
    const names = acme(name);
    expect(read(names, text, { AccountId: ACCOUNT })).toBe(text);
    expect(read(names, `For ${name}`, { AccountId: ACCOUNT })).toBe('For fake_ab12');
  });

  it.each([
    ['Total', 'le total du devis, TOTAL', 'Devis Total 2027', 'Devis fake_ab12 2027'],
    ['Express', 'livraison express, Éxpress', 'Express rappelle', 'fake_ab12 rappelle'],
    ['GO', 'go, on y va: Go', 'Contrat GO', 'Contrat fake_ab12'],
    ['Le Monde', 'tout le monde, LE MONDE', 'Abonnement Le  Monde', 'Abonnement fake_ab12'],
    ['Service Client', 'votre service client', 'Service Client, 2', 'fake_ab12, 2'],
  ])(
    'finds a company whose whole name any text says, %s, as its record writes it alone',
    (name, says, names, written) => {
      const run = acme(name);
      const options = { names: run.around({ AccountId: ACCOUNT }), digest };
      for (const machines of [false, true]) {
        expect(redactText(says, { ...options, machines })).toBe(says);
        expect(redactText(names, { ...options, machines })).toBe(written);
      }
      expect(redactShortText(says, options)).toBe(says);
      // Two letters are too few for a text of one line.
      expect(redactShortText(names, options)).toBe(name.length > 2 ? written : names);
      const [company] = options.names.companies;
      expect([says, names].map((text) => namesCompany(text, company!, true))).toEqual([
        false,
        name.length > 2,
      ]);
    },
  );

  it.each([
    'Contrat de <b>Quenneville</b> Marine',
    'Contrat de Quenne<wbr>ville Marine',
    'Contrat de Quenne<b>ville</b>&ensp;Marine',
    '<b>Contact</b>Quenneville Marine',
  ])('is told left as redact finds it, whatever its tags cut: %s', (text) => {
    const run = acme('Quenneville Marine SAS');
    const names = run.around({ AccountId: ACCOUNT });
    expect(namesCompany(text, names.companies[0]!, true)).toBe(true);
    const written = redactText(text, { names, digest, machines: true, encoded: true });
    expect(written).toContain('fake_ab12');
    expect(namesCompany(written, names.companies[0]!, true)).toBe(false);
  });

  it('takes the longest name of two companies that begin alike, and no part of a person', () => {
    const names = acme('Quenneville SA');
    names.addCompany(OTHER, 'Quenneville Marine SAS', () => 'fake_cd34');
    names.addPerson({ id: CONTACT, first: 'Marie', last: 'Quenneville' }, () => ({
      first: 'Alex',
      last: 'Ashbury',
    }));
    expect(
      read(names, 'Quenneville Marine; Quenneville; Marie Quenneville; M. Quenneville', {
        AccountId: ACCOUNT,
        ParentId: OTHER,
      }),
    ).toBe('fake_cd34; fake_ab12; Alex Ashbury; M. Ashbury');
  });

  it('leaves a link and an address that hold it without its legal form', () => {
    const names = acme('Quenneville SA');
    const text = 'https://files.example/Quenneville/42';
    expect(read(names, text, { AccountId: ACCOUNT })).toBe(text);
    expect(read(names, 'Quenneville@quenneville.example', { AccountId: ACCOUNT })).toBe(
      `redacted-${'a'.repeat(8)}@example.invalid`,
    );
  });

  it('leaves the word that only holds it, and an address', () => {
    const text = 'Acmesoft, https://acme.example.com/Acme';
    expect(redactShortText(text, { names: acme().around({ AccountId: ACCOUNT }), digest })).toBe(
      text,
    );
  });

  it("reads the record's own values before a company's", () => {
    const names = acme();
    expect(
      redactText('Acme', {
        known: [{ original: 'Acme', masked: 'Own' }],
        names: names.around({ AccountId: ACCOUNT }),
        digest,
      }),
    ).toBe('Own');
  });
});

describe('a name of the run within the length of its field', () => {
  it('holds the text to it', () => {
    const names = naming('Al', 'Li', { first: 'Alexander', last: 'Ashbury-Cole' });
    const options = { names: names.around({}), digest, length: 12 };
    expect(redactShortText('With Al Li', options).length).toBeLessThanOrEqual(12);
    expect(redactText('With Al Li', options).length).toBeLessThanOrEqual(12);
  });
});

describe('RunNames.doubtsIn', () => {
  /** The words of a text that may be a name the run leaves there. */
  function doubts(names: RunNames, text: string, record: Record<string, unknown> = {}): string[] {
    return names.doubtsIn(text, record).map(({ start, end }) => text.slice(start, end));
  }

  it.each([
    ['Mark', 'Stone', 'please mark stone as delivered', 'mark stone'],
    ['Will', 'Power', 'it needs will power', 'will power'],
    ['Rose', 'Waters', 'Rose waters the garden', 'Rose waters'],
    ['Luz', 'Roja', 'la luz roja sigue encendida', 'luz roja'],
    ['Pierre', 'Blanche', 'la pierre blanche est livrée', 'pierre blanche'],
    ['Rose', 'Martin', 'Invite Martin, Rose and Paul', 'Martin, Rose'],
  ])(
    'gives the words that may be %s %s and that the run leaves: %s',
    (first, last, text, expected) => {
      const names = naming(first, last);
      expect(read(names, text)).toBe(text);
      expect(doubts(names, text)).toEqual([expected]);
    },
  );

  it('gives a first name alone that may be someone’s on a record about them, and nowhere else', () => {
    const names = naming('Nancy', 'Dupont');
    const text = 'Livraison à Nancy';
    expect(read(names, text, { ContactId: CONTACT })).toBe(text);
    expect(doubts(names, text, { ContactId: CONTACT })).toEqual(['Nancy']);
    expect(doubts(names, text, { ContactId: OTHER })).toEqual([]);
    expect(doubts(names, text)).toEqual([]);
  });

  it.each([
    // A text an earlier masking left so: the name it held is replaced there, and no longer says who.
    ['Hope', 'Spoke with Alex. Close the hope file.', ['hope']],
    ['Hope', 'Spoke with Alex. Close the Hope file.', ['Hope']],
    ['Sue', 'Spoke with Alex. sue prefers mail', ['sue']],
    ['Mark', 'Spoke with Alex. mark prefers mail', ['mark']],
    ['Claire', 'Vu avec Alex. claire préfère le mail, colis de claire', ['claire', 'claire']],
    ['Clément', 'Vu avec Alex. clément préfère le mail', ['clément']],
    ['Nancy', 'Vu avec Alex. livraison à nancy', ['nancy']],
    ['June', 'Alex called. Close the june file.', ['june']],
    // What the sentence says is the word.
    ['Hope', 'Spoke with Alex. We hope to hear from her, hope this helps', []],
    ['Will', 'Alex called. She will call, the order will ship Monday', []],
    ['Claire', 'Vu avec Alex. La situation est claire', []],
    ['Max', 'Alex called. max amount 3000, 10 users max', []],
  ])(
    'gives what a text about %s leaves of the first name, but where the sentence says the word: %s',
    (first, text, left) => {
      const names = naming(first, 'Lefèvre');
      expect(read(names, text, { WhoId: CONTACT })).toBe(text);
      expect(doubts(names, text, { WhoId: CONTACT })).toEqual(left);
      expect(doubts(names, text)).toEqual([]);
    },
  );

  it.each([
    ['Will', 'Price', 'she will price it on Monday'],
    ['Will', 'Best', 'We will best serve you'],
    ['Will', 'Smith', 'Smith will call back'],
    ['Mark', 'Stone', 'The stone is marked'],
    ['Marie', 'Dupont', 'Anne-Marie Dupont called'],
  ])('gives nothing where the words say no one: %s %s, %s', (first, last, text) => {
    const names = naming(first, last);
    expect(read(names, text)).toBe(text);
    expect(doubts(names, text)).toEqual([]);
  });

  it('gives nothing of what the run replaces, whatever may be read beside it', () => {
    const names = naming('Mark', 'Stone');
    expect(doubts(names, 'Mark Stone called, then mark stone was paid')).toEqual(['mark stone']);
    expect(doubts(names, 'Mark Stone called')).toEqual([]);
    expect(doubts(new RunNames(), 'please mark stone')).toEqual([]);
  });

  it('reads whoever wrote in, in the texts about their message alone', () => {
    const names = new RunNames();
    names.addSender([CASE], 'Mark Stone', () => 'Alex Ashbury');
    expect(doubts(names, 'please mark stone as delivered', { ParentId: OTHER })).toEqual([]);
  });
});
