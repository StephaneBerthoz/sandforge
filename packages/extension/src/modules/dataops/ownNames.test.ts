import { describe, expect, it } from 'vitest';

import { ownNamesLeftIn, ownNamesOf, withOwnNames } from './ownNames.js';
import { RunNames } from './runNames.js';
import { redactText, type KnownValue } from './textRedaction.js';

const digest = (): string => 'a'.repeat(64);

/** The values of a contact, given another first and last name. */
const contact = (first: string, last: string): Array<KnownValue & { field: string }> => [
  { field: 'FirstName', original: first, masked: 'Alex' },
  { field: 'LastName', original: last, masked: 'Ashbury' },
];

/** A text of the contact as the run writes it. */
const read = (text: string, known: readonly KnownValue[]): string =>
  redactText(text, { known, names: ownNamesOf(known), digest });

describe('ownNamesOf', () => {
  it.each([
    ['Rémi', 'Lefèvre', 'vu avec remi lefevre hier', 'vu avec Alex Ashbury hier'],
    ['Rémi', 'Lefèvre', 'lefevre, remi', 'Ashbury, Alex'],
    ['Will', 'Müller', 'will muller called', 'Alex Ashbury called'],
    ['Will', 'Müller', 'muller will', 'Ashbury Alex'],
    ['Hope', 'de la Tour', 'Hope De La Tour', 'Alex Ashbury'],
    ['Jean-Pierre', "O'Brien", "jean pierre o'brien", 'Alex Ashbury'],
    ['André', 'Côté', 'andre cote', 'Alex Ashbury'],
  ])('finds the record’s own %s %s however it is typed: %s', (first, last, text, expected) => {
    expect(read(text, contact(first, last))).toBe(expected);
  });

  it('finds a name one field holds whole, in either order', () => {
    const known = [{ field: 'AssistantName', original: 'Zoé Bell', masked: 'fake_1' }];
    expect(read('call zoe bell, or BELL Zoe', known)).toBe('call fake_1, or fake_1');
  });

  it('finds that of a record named by its Name, where the run says it is a person’s', () => {
    const name = { field: 'Name', original: 'Zoé Bell', masked: 'Alex Ashbury' };
    expect(read('call BELL Zoe', [{ ...name, whole: true }])).toBe('call Alex Ashbury');
    expect(read('call BELL Zoe', [name])).toBe('call BELL Zoe');
  });

  it('finds each name alone of whoever a field of the record names whole', () => {
    const known = [{ field: 'SuppliedName', original: 'Jean Young-Durand', masked: 'fake_1' }];
    expect(read('J. Young-Durand signe, M. Young-Durand, young durand', known)).toBe(
      'fake_1 signe, M. fake_1, fake_1',
    );
    expect(read('A young man wears blue', known)).toBe('A young man wears blue');
    const tool = [{ field: 'SuppliedName', original: 'Microsoft Teams', masked: 'fake_1' }];
    expect(read('Microsoft Teams: Teams is down', tool)).toBe('fake_1: Teams is down');
  });

  it('writes the token where the run empties the names', () => {
    const known = contact('Rémi', 'Lefèvre').map((value) => ({ ...value, masked: null }));
    expect(read('vu remi lefevre', known)).toBe('vu [REDACTED]');
  });

  it('leaves the words of one of the two alone, typed without their accents', () => {
    // "Cote" is a word: a last name alone keeps the rule of the record's values.
    expect(read('la cote est haute', contact('André', 'Côté'))).toBe('la cote est haute');
  });

  it('is none without a first and a last name, nor of values that say no field', () => {
    expect(ownNamesOf([])).toBeUndefined();
    expect(ownNamesOf(contact('Rémi', 'Lefèvre').slice(0, 1))).toBeUndefined();
    expect(ownNamesOf(contact('Rémi', 'Lefèvre').slice(1))).toBeUndefined();
    expect(
      ownNamesOf(contact('Rémi', 'Lefèvre').map(({ original, masked }) => ({ original, masked }))),
    ).toBeUndefined();
    expect(ownNamesOf([{ field: 'Phone', original: '0612345678', masked: 'x' }])).toBeUndefined();
  });
});

describe('withOwnNames', () => {
  it('reads what stands before a name on its line, of the record’s own and of the run’s', () => {
    const run = new RunNames();
    run.addPerson({ id: '003000000000002AAA', first: 'Paul', last: 'Long' }, () => ({
      first: 'Robin',
      last: 'Hale',
    }));
    const known = contact('Astrid', 'Petit');
    const names = withOwnNames(known, run.around({ Id: '003000000000001AAA' }));
    const written = (text: string): string => redactText(text, { known, names, digest });

    expect(written('Mme <b>Petit</b>, M. <i>Long</i>: a petit souci, a <i>long</i> call')).toBe(
      'Mme <b>Ashbury</b>, M. <i>Hale</i>: a petit souci, a <i>long</i> call',
    );
  });
});

describe('the names of a record and those of the run, looked for on one reading', () => {
  const run = new RunNames();
  const PEOPLE = [
    ['003000000000001AAA', 'Isaure', 'Quillfeather', 'Éloi', 'Perrin'],
    ['003000000000002AAA', 'Adèle', 'Morvandel', 'Noé', 'Fontaine'],
    ['003000000000003AAA', 'Gaspard', 'Ferrancourt', 'Hugo', 'Ashbury'],
    ['003000000000004AAA', 'Adèle', 'Ferrancourt Dupuis', 'Lou', 'Vasseur'],
  ] as const;
  for (const [id, first, last, ...written] of PEOPLE) {
    run.addPerson({ id, first, last }, () => ({ first: written[0], last: written[1] }));
  }
  /** An email whose sender's name one field holds whole, and the contact of the same name. */
  const SENDER = [{ field: 'FromName', original: 'Adèle Ferrancourt', masked: 'Alex Ashbury' }];
  const written = (text: string, known: readonly KnownValue[] = SENDER): string =>
    redactText(text, {
      known,
      names: withOwnNames(known, run.around({ Id: '02s000000000001AAA' })),
      digest,
      machines: true,
    });

  it.each([
    [
      '<p>Bonjour Isaure Quillfeather,</p><p>Adèle Ferrancourt</p>',
      '<p>Bonjour Éloi Perrin,</p><p>Alex Ashbury</p>',
    ],
    ['<p>Bonjour Isaure Quillfeather,</p>', '<p>Bonjour Éloi Perrin,</p>'],
    ['Bonjour Isaure Quillfeather,\nAdèle Ferrancourt', 'Bonjour Éloi Perrin,\nAlex Ashbury'],
    ['Bonjour Isaure\nQuillfeather, à vous', 'Bonjour Éloi\nPerrin, à vous'],
    [
      '<p>Adèle Ferrancourt</p><p>Quillfeather Isaure</p><p>M. Quillfeather</p>',
      '<p>Alex Ashbury</p><p>Perrin Éloi</p><p>M. Perrin</p>',
    ],
  ])('replaces both names of whoever an email signed by another is to: %j', (text, expected) => {
    expect(written(text)).toBe(expected);
    expect(written(text, contact('Adèle', 'Ferrancourt'))).toBe(expected);
  });

  it('replaces the last name too of someone with the first name of the record, or with its last one', () => {
    expect(written('Adèle Morvandel vous écrit')).toBe('Noé Fontaine vous écrit');
    expect(written('Morvandel, Adèle')).toBe('Fontaine, Noé');
    expect(written('Gaspard Ferrancourt vous écrit')).toBe('Hugo Ashbury vous écrit');
    expect(written('Adèle Ferrancourt Dupuis vous écrit')).toBe('Lou Vasseur vous écrit');
  });

  it('gives the record the name it is given itself, where one of the run has it too', () => {
    run.addPerson({ id: '003000000000005AAA', first: 'Adèle', last: 'Ferrancourt' }, () => ({
      first: 'Victor',
      last: 'Hervieux',
    }));
    expect(written('Adèle Ferrancourt vous écrit')).toBe('Alex Ashbury vous écrit');
  });

  it('reads the texts for the names of the record where the run holds companies alone', () => {
    const companies = new RunNames();
    companies.addCompany('001000000000001AAA', 'Quillmar', () => 'Aster');
    const names = withOwnNames(SENDER, companies.around({ AccountId: '001000000000001AAA' }));
    expect(redactText('Adèle Ferrancourt, Quillmar', { known: SENDER, names, digest })).toBe(
      'Alex Ashbury, Aster',
    );
  });

  it('reads them so where it was given the companies and no one', () => {
    const names = withOwnNames(SENDER, {
      companies: [{ original: 'Quillmar', masked: 'Aster' }],
      foundIn: () => [],
      withoutItsOwn: true,
    });
    expect(redactText('Adèle Ferrancourt, Quillmar', { known: SENDER, names, digest })).toBe(
      'Alex Ashbury, Aster',
    );
  });
});

describe('ownNamesLeftIn', () => {
  it('gives the first and the last name a text still holds, and the name whole', () => {
    const known = [
      ...contact('Rémi', 'Lefèvre'),
      { field: 'AssistantName', original: 'Zoé Bell', masked: 'fake_1' },
    ];
    const fields = (text: string): string[] => ownNamesLeftIn(text, known).map((v) => v.field);
    expect(fields('vu remi lefevre')).toEqual(['FirstName', 'LastName']);
    expect(fields('BELL zoe')).toEqual(['AssistantName']);
    expect(fields('vu Alex Ashbury et fake_1')).toEqual([]);
    expect(fields('rien de personnel')).toEqual([]);
  });

  it('gives them where the last name alone is left, and not for a word the made-up one stands beside', () => {
    const fields = (text: string, last: string): string[] =>
      ownNamesLeftIn(text, contact('Peter', last)).map((v) => v.field);
    expect(fields('Mme Lindqvist signale un colis perdu', 'Lindqvist')).toEqual([
      'FirstName',
      'LastName',
    ]);
    expect(fields('Mr Long called', 'Long')).toEqual(['FirstName', 'LastName']);
    expect(fields('Mr Ashbury long call', 'Long')).toEqual([]);
    expect(fields('vu avec Tor Ashbury', 'Lindqvist')).toEqual([]);
  });

  it('gives the name whole where one of its two names is left alone', () => {
    const fields = (text: string, name: string): string[] =>
      ownNamesLeftIn(text, [{ field: 'SuppliedName', original: name, masked: 'fake_1' }]).map(
        (value) => value.field,
      );
    for (const [name, text] of [
      ['Will Müller', 'fake_1 : M. Müller signe'],
      ['Jean Young-Durand', 'J. Young-Durand'],
      ['Hope de la Tour', 'Mme de la Tour'],
    ]) {
      expect(fields(text, name), text).toEqual(['SuppliedName']);
    }
    expect(fields('Le marchand de fleurs aime la rose rouge', 'Rose Marchand')).toEqual([]);
    expect(fields('Teams is down', 'Microsoft Teams')).toEqual([]);
  });

  it('counts no name made up for the record that is another of its own', () => {
    const known = [
      { field: 'FirstName', original: 'Rémi', masked: 'Paul' },
      { field: 'LastName', original: 'Lefèvre', masked: 'Remi Lefevre' },
    ];
    expect(ownNamesLeftIn('vu Paul Remi Lefevre', known)).toEqual([]);
  });
});
