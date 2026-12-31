import { describe, it, expect } from 'vitest';
import { nameKeyOf } from '../dataops/runFullNames.js';
import {
  aloneKeyOf,
  halvesSay,
  isALastKey,
  lastKeyOf,
  lastKeysOfWhole,
  PeopleOfTheRun,
} from './peopleOfTheRun.js';

const CONTACT = '003000000000001AAA';
const OTHER = '003000000000002AAA';
const CASE = { Id: '500000000000001AAA', ContactId: CONTACT };

/** The people of a run, `Will Müller` and `Mark Stone` among them. */
const people = (everything = true): PeopleOfTheRun => {
  const run = new PeopleOfTheRun(everything);
  run.addPerson(CONTACT, 'Will', 'Müller');
  run.addPerson(OTHER, 'Mark', 'Stone');
  return run;
};
const key = (name: string): string => nameKeyOf(name) ?? '';

describe('PeopleOfTheRun', () => {
  it('finds a person whose first name is a verb as the run finds them, in any case and either order', () => {
    const run = people();

    for (const text of ['Seen with will müller', 'WILL MULLER called', 'Müller, Will']) {
      expect([...run.foundIn(text)]).toContain(key('Will Müller'));
    }
    expect([...run.foundIn('The invoice will follow')]).toEqual([]);
  });

  it('finds a first name alone in the texts about its person, and nowhere else', () => {
    const run = new PeopleOfTheRun(true);
    run.addPerson(CONTACT, 'Marie', 'Dupont');

    expect([...run.foundIn('Call Marie tomorrow', CASE)]).toEqual([aloneKeyOf('Marie')]);
    expect(run.foundIn('Call Marie tomorrow', { Id: CASE.Id, ContactId: OTHER }).size).toBe(0);
    expect(run.foundIn('Call Marie tomorrow').size).toBe(0);
  });

  it('gives apart the words that may be a name or a sentence, which the run leaves', () => {
    const run = people();
    const text = 'please mark stone as delivered';

    expect(run.foundIn(text).size).toBe(0);
    expect([...run.doubtsIn(text)]).toEqual([key('Mark Stone')]);
    expect(run.doubtsIn('Delivered on Monday').size).toBe(0);
  });

  it('gives apart in a rich text the words the run leaves in it, and finds a name its tags stand against', () => {
    const run = new PeopleOfTheRun(true);
    run.addPerson(CONTACT, 'Rose', 'Waters');
    run.addPerson(OTHER, 'Summer', 'Rains');
    for (const [text, name] of [
      ['<p>the waters rose</p>', 'Rose Waters'],
      ['<p>When the waters rose<br>we left</p>', 'Rose Waters'],
      ['<p>The waters rose&nbsp;by 3 cm</p>', 'Rose Waters'],
      ['<p>The <b>waters rose</b> by 3 cm</p>', 'Rose Waters'],
      ['<img src="x.png" alt="the waters rose">', 'Rose Waters'],
      ['<p>the summer rains</p>', 'Summer Rains'],
    ]) {
      expect([...run.foundIn(text)], text).toEqual([]);
      expect([...run.doubtsIn(text)], text).toEqual([key(name)]);
    }
    for (const text of [
      '<p>rose waters a appelé</p>',
      '<p><b>The waters rose</b> file</p>',
      '<p>Tel <b>rose waters</b>06 00 00 00 00</p>',
      '<img alt="Rose Waters">',
      '<!-- Rose Waters -->',
    ]) {
      expect([...run.foundIn(text)], text).toEqual([key('Rose Waters')]);
    }
    expect(run.foundIn('<td>Rose</td><td>Waters</td>').size).toBe(0);
  });

  it('gives apart someone whose two names stand each in its cell or on its line of a page, which the run leaves', () => {
    const run = new PeopleOfTheRun(true);
    run.addPerson(CONTACT, 'Rose', 'Waters');
    run.addPerson(OTHER, 'Astrid', 'Lindqvist');
    for (const text of [
      '<table><tr><td>Astrid</td><td>Lindqvist</td><td>Lyon</td></tr></table>',
      '<p>Lindqvist</p>\n<p>Astrid</p>',
      '<p>Vu avec Astrid<br>Lindqvist</p>',
      '<td>Astrid</td><td>Lyon</td><td>Lindqvist</td>',
    ]) {
      expect(run.foundIn(text).size, text).toBe(0);
      expect([...run.doubtsIn(text)], text).toEqual([key('Astrid Lindqvist')]);
    }
    for (const text of [
      '<tr><td>Astrid</td><td>Lyon</td></tr><tr><td>12</td><td>Lindqvist</td></tr>',
      '<td>Astrid</td><td>06 00 00 00 00</td>',
      '<p>Rose</p><p>The garden waters</p>',
    ]) {
      expect(run.doubtsIn(text).size, text).toBe(0);
    }
    // By the rules someone wrote, a text is read by its lines alone.
    const byRules = new PeopleOfTheRun(true, Infinity, { everyForm: false });
    byRules.addPerson(OTHER, 'Astrid', 'Lindqvist');
    expect(byRules.doubtsIn('<td>Astrid</td><td>Lindqvist</td>').size).toBe(0);
  });

  it('gives apart someone whose names other words are joined to, spelled a letter at a time or said for two people', () => {
    const run = new PeopleOfTheRun(true);
    run.addPerson(CONTACT, 'Astrid', 'Lindqvist');
    const both = [key('Astrid Lindqvist')];
    for (const text of [
      'CV-Astrid-Lindqvist.pdf',
      'Scan in /docs/Astrid/Lindqvist',
      'Astrid and Paul Lindqvist',
      'A S T R I D  L I N D Q V I S T',
    ]) {
      expect(run.foundIn(text).size, text).toBe(0);
      expect([...run.doubtsIn(text)], text).toEqual(both);
    }
    // A last name alone is no more read of anyone else spelled so than written so.
    expect(run.doubtsIn('L I N D Q V I S T').size).toBe(0);
    expect([...run.doubtsIn('L I N D Q V I S T', { ContactId: CONTACT })]).toEqual([
      lastKeyOf('Lindqvist'),
    ]);
    for (const text of [
      'Anna-Astrid Lindberg',
      'SKU-LINDQVIST-4417',
      'Astrid and the Lindqvist file',
      'Astrid and Paul Lindberg',
      'Lindqvist-Dahl-Astrid',
    ]) {
      expect(run.doubtsIn(text).size, text).toBe(0);
    }
  });

  it('finds the two names of someone in a link, and gives apart a last name alone, which the run leaves', () => {
    const run = new PeopleOfTheRun(true);
    run.addPerson(CONTACT, 'Jörg', 'Lindqvist');
    const both = [key('Jörg Lindqvist')];
    for (const [link, held, left] of [
      ['www.lindqvist-plomberie.example', [lastKeyOf('Lindqvist')], []],
      ['https://social.example/in/j%C3%B6rg-lindqvist-4a1', both, both],
      ['https://social.example/in/lindqvist.jorg?of=8', both, both],
      ['https://social.example/%E0%A4%A', [], []],
      ['https://shop.example/parcel/42', [], []],
    ] as const) {
      const rich = `<p>Voir <a href="${link.startsWith('www') ? `https://${link}` : link}">ici</a></p>`;
      for (const text of [`Voir ${link}`, rich]) {
        expect([...run.foundIn(text, CASE)], text).toEqual(left);
        expect([...run.doubtsIn(text, CASE)], text).toEqual(held);
      }
    }
    // Beside one, and in an address, which the run writes over.
    const beside = 'M. Lindqvist, www.lindqvist-plomberie.example';
    expect([...run.foundIn(beside, CASE)]).toEqual([lastKeyOf('Lindqvist')]);
    expect(run.foundIn('jorg.lindqvist@mail.example', CASE).size).toBe(1);
    // Two links side by side name no one between them.
    const two = 'https://a.example/jorg https://lindqvist.example/';
    expect([...run.doubtsIn(two, { Id: CASE.Id })]).toEqual([]);
  });

  it('finds a name in every form a run that anonymizes everything reads one in', () => {
    const run = new PeopleOfTheRun(true);
    run.addPerson(CONTACT, 'Jörg', 'Lindqvist');
    const both = [key('Jörg Lindqvist')];
    for (const [text, held] of [
      ['=?UTF-8?Q?J=C3=B6rg_Lindqvist?=', both],
      ['<p>J&ouml;rg Lind&shy;qvist</p>', both],
      ['Jörg Lind-\nqvist', both],
      ['JorgLindqvist', both],
      ['lindqvistjorg', both],
      ['jorg_lindqvist', both],
      ['login: jlindqvist', [lastKeyOf('Lindqvist')]],
      ['https://git.example/jlindqvist', [lastKeyOf('Lindqvist')]],
      ['jlindqvist', []],
      ['Lindqvistson', []],
    ] as const) {
      expect([...run.foundIn(text, { Id: '500000000000002AAA' })], text).toEqual(held);
    }
    // The rules someone wrote read none of them, nor does what verifies them.
    const byRules = new PeopleOfTheRun(true, Infinity, { everyForm: false });
    byRules.addPerson(CONTACT, 'Jörg', 'Lindqvist');
    for (const text of ['Jörg Lind\u00adqvist', 'JorgLindqvist', 'login: jlindqvist']) {
      expect([...byRules.foundIn(text)], text).toEqual([]);
    }
  });

  it('finds a name after a quote that closes, and within one', () => {
    const run = new PeopleOfTheRun(true);
    run.addPerson(CONTACT, 'Marie', 'Dupont');
    for (const text of [
      '<p>Objet : &#39;Facture 45&#39; Marie Dupont a rappel&eacute;</p>',
      'the clients&#39; Marie Dupont',
      '&lsquo;Urgent&rsquo; Marie Dupont',
      "'Facture 45' Marie Dupont",
      "'Marie Dupont' a dit",
    ]) {
      expect([...run.foundIn(text)], text).toEqual([key('Marie Dupont')]);
    }
    for (const text of ["<p>'M. Dupont' a dit</p>", '&#39;M. Dupont&#39; a dit']) {
      expect([...run.foundIn(text)], text).toEqual([lastKeyOf('Dupont')]);
    }
    expect([...run.foundIn("O' Marie Dupont, O'Marie Dupont")]).toEqual([]);
  });

  it('reads a link as any other words in a run of the mode standard', () => {
    const run = people(false);
    const link = 'https://social.example/?of=will müller';
    expect([...run.foundIn(link)]).toEqual([key('Will Müller')]);
    expect(run.doubtsIn(link).size).toBe(0);
  });

  it('finds the half of a full name the run left, and tells it from a word a made-up name has', () => {
    const run = new PeopleOfTheRun(true);
    run.addPerson(CONTACT, 'Isaure', 'Quillfeather');
    run.addPerson(OTHER, 'Rose', 'Ferrancourt');
    const wrote = new Set([key('Xavier Perrin'), key('Hugo Marchand')]);
    const said = (before: string, text: string): string | undefined =>
      halvesSay(run.halvesIn(text, before), (name) => wrote.has(name));

    const mail = '<p>Bonjour Isaure Quillfeather,</p>';
    expect(said(mail, '<p>Bonjour Isaure Perrin,</p>')).toBe('name');
    expect(said(mail, '<p>Bonjour Xavier Quillfeather,</p>')).toBe('name');
    expect(said(mail, '<p>Bonjour Isaure,</p>')).toBe('name');
    expect(said(mail, '<p>Bonjour Xavier Perrin,</p>')).toBeUndefined();
    expect(said(mail, mail)).toBeUndefined();
    const word = 'Rose pâle pour Rose Ferrancourt';
    expect(said(word, 'Rose pâle pour Hugo Marchand')).toBeUndefined();
    expect(said(word, 'Rose pâle pour Rose Marchand')).toBeDefined();
    // Read by no run of the mode standard, which leaves the names of others.
    expect(people(false).halvesIn('Will Perrin called', 'Will Müller called')).toEqual([]);
  });

  it('finds in a rich text what a tag cuts, or parts from a label, in each way it reads', () => {
    const run = new PeopleOfTheRun(true);
    run.addPerson(CONTACT, 'Isaure', 'Quillfeather');
    for (const text of [
      'Isaure Quill<b>feather</b><label>zq@acme.example</label>',
      '<label>zq@acme.example</label>Isaure <b>Quillfeather</b>',
      '<b>Contact</b><i>Isaure</i> Quill<b>feather</b>',
      '<b>Isaure</b>&#8239;<b>Quillfeather</b>',
      '<b>Quillfeather</b>&mdash;<b>Isaure</b>',
      '<x-note>Isaure</x-note> Quillfeather',
      'From: <Isaure Quillfeather>',
    ]) {
      expect([...run.foundIn(text)], text).toEqual([key('Isaure Quillfeather')]);
    }
    for (const text of [
      '<label>Dossier 12</label>Mme Quillfeather',
      '<b>12</b>M<sup>me</sup> Quillfeather',
    ]) {
      expect([...run.foundIn(text)], text).toEqual([lastKeyOf('Quillfeather')]);
    }
  });

  it.each([
    ['https://acme.example/in/isaure-quillfeather', 'https://acme.example/in/isaure-perrin'],
    [
      'https://acme.example/?name=Isaure%20Quillfeather',
      'https://acme.example/?name=Isaure%20Perrin',
    ],
    ['IsaureQuillfeather', 'IsaurePerrin'],
    ['CV_Isaure_Quillfeather.pdf', 'CV_Isaure_Perrin.pdf'],
    ['CV_Isaure_Quillfeather.pdf', 'CV_Xavier_Quillfeather.pdf'],
    [
      '<a href="https://acme.example/in/isaure-quillfeather">vu</a>',
      '<a href="https://acme.example/in/isaure-perrin">vu</a>',
    ],
  ])('finds the half of a name a run left where no space parts the two: %s', (before, text) => {
    const run = new PeopleOfTheRun(true);
    run.addPerson(CONTACT, 'Isaure', 'Quillfeather');
    const said = halvesSay(run.halvesIn(text, before), (name) => name === key('Xavier Perrin'));
    expect(said).toBe('name');
  });

  it('says whether the texts of the run are read for a name it found', () => {
    const run = new PeopleOfTheRun(true);
    run.addWhole(CONTACT, 'Customer Service');
    run.addPerson(OTHER, 'Isaure', 'Quillfeather');
    expect(run.isLookedFor(key('Isaure Quillfeather'))).toBe(true);
    expect(run.isLookedFor(lastKeyOf('Quillfeather')!)).toBe(true);
    expect(run.isLookedFor(aloneKeyOf('Isaure')!)).toBe(true);
    expect(run.isLookedFor(key('Customer Service'))).toBe(false);
  });

  it('gives apart half a name whose word is one the run draws too', () => {
    const run = new PeopleOfTheRun(true);
    run.addPerson(CONTACT, 'Robin', 'Quillfeather');
    const halves = run.halvesIn('Seen with Robin Hale', 'Seen with Robin Quillfeather');
    expect(halvesSay(halves, () => false)).toBe('words');
    expect(halvesSay(halves, (name) => name === key('Robin Hale'))).toBeUndefined();
  });

  it('looks in a run of the mode standard for a full name as it is written alone, and doubts nothing', () => {
    const run = people(false);

    expect([...run.foundIn('Seen with Will Müller')]).toEqual([key('Will Müller')]);
    expect(run.foundIn('Müller, Will').size).toBe(0);
    expect(run.doubtsIn('please mark stone as delivered').size).toBe(0);
  });

  it('finds whoever wrote in in the texts about their message, and gives them apart in the others', () => {
    const run = new PeopleOfTheRun(true);
    const message = { ...CASE, SuppliedName: 'Lena Brandt', SuppliedEmail: 'office@example.com' };
    run.addWholeOf(message, 'SuppliedName');
    const text = 'Lena Brandt asked for a copy';
    const other = { Id: '500000000000002AAA' };

    expect(run.sendersApart).toBe(1);
    expect([...run.foundIn(text, message)]).toContain(key('Lena Brandt'));
    expect(run.foundIn(text, other).size).toBe(0);
    expect([...run.sendersApartIn(text, other)]).toEqual([key('Lena Brandt')]);
    expect(run.sendersApartIn(text, message).size).toBe(0);
  });

  it('finds past the most people it takes the full name in its order', () => {
    const run = new PeopleOfTheRun(true, 1);
    run.addPerson(CONTACT, 'Will', 'Müller');
    run.addPerson(OTHER, 'Marie', 'Dupont');

    expect([...run.foundIn('Marie Dupont called')]).toContain(key('Marie Dupont'));
    expect(run.has(key('Marie Dupont'))).toBe(true);
    // Six names: two of the people, and a first and a last name for each.
    expect(run.size).toBe(6);
  });

  it('takes no name of one word', () => {
    const run = new PeopleOfTheRun(true);

    expect(run.addPerson(CONTACT, '', 'Dupont')).toBeUndefined();
    run.addWhole(OTHER, 'Dupont');
    expect(run.foundIn('Dupont called').size).toBe(0);
  });
});

describe('PeopleOfTheRun, a last name alone', () => {
  const run = (everything = true): PeopleOfTheRun => {
    const held = new PeopleOfTheRun(everything);
    held.addPerson(CONTACT, 'Astrid', 'Lindqvist');
    held.addPerson(OTHER, 'Ana', 'Garcia Lopez');
    return held;
  };
  const about = (ContactId: string | null) => ({ Id: CASE.Id, ContactId });

  it('finds it in the texts about its person, after a civility or not', () => {
    for (const text of [
      'Mme Lindqvist signale un colis perdu',
      'Colis perdu, rappeler Lindqvist',
      'lindqvist a rappelé',
      "Lindqvist's parcel",
      'Vu avec Tor Lindqvist',
    ]) {
      expect([...run().foundIn(text, about(CONTACT))], text).toEqual([lastKeyOf('Lindqvist')]);
    }
  });

  it('finds it after a civility alone in the texts about anyone else', () => {
    for (const record of [about(OTHER), about(null)]) {
      expect([...run().foundIn('Vu avec Mme Lindqvist', record)]).toEqual([lastKeyOf('Lindqvist')]);
      expect(run().foundIn('Colis perdu, rue Lindqvist', record).size).toBe(0);
    }
  });

  it('names the word that stands there of a last name of several', () => {
    const held = run();
    expect([...held.foundIn('Mme Lopez a appelé', about(OTHER))]).toEqual([lastKeyOf('Lopez')]);
    expect([...held.foundIn('Mme Garcia Lopez', about(OTHER))]).toEqual([
      lastKeyOf('Garcia-Lopez'),
    ]);
    expect(held.has(lastKeyOf('garcia lopez') ?? '')).toBe(true);
  });

  it('reads a rich text by the words of its lines', () => {
    for (const text of [
      '<p>Vu avec Mme <strong>Lindqvist</strong></p>',
      'Vu avec Mme&nbsp;Lindqvist',
      '<a href="#">Mme</a> Lindqvist',
    ]) {
      expect([...run().foundIn(text)], text).toEqual([lastKeyOf('Lindqvist')]);
    }
    expect(run().foundIn('<p>Merci Mme</p><p>Lindqvist, rue du Port</p>').size).toBe(0);
  });

  it('looks for that of someone with no first name, and of whoever wrote in by their address', () => {
    const held = new PeopleOfTheRun(true);
    expect(held.addPerson(CONTACT, null, 'Lindqvist')).toBeUndefined();
    held.addWhole(OTHER, 'Björn Sandberg');
    expect([...held.foundIn('Rappeler Lindqvist', about(CONTACT))]).toEqual([
      lastKeyOf('Lindqvist'),
    ]);
    expect([...held.foundIn('Vu avec Hr. Sandberg')]).toEqual([lastKeyOf('Sandberg')]);
  });

  it('gives one that may be a word of the sentence apart', () => {
    const held = new PeopleOfTheRun(true);
    held.addPerson(CONTACT, 'Peter', 'Long');
    expect(held.foundIn('Long call yesterday', about(CONTACT)).size).toBe(0);
    expect([...held.doubtsIn('Long call yesterday', about(CONTACT))]).toEqual([lastKeyOf('Long')]);
    expect(held.doubtsIn('It was a long wait', about(CONTACT)).size).toBe(0);
  });

  it('gives that of whoever wrote in, whom no address proves, apart in the texts about another message', () => {
    const held = new PeopleOfTheRun(true);
    const message = { ...CASE, SuppliedName: 'Lena Brandt', SuppliedEmail: 'office@example.com' };
    held.addWholeOf(message, 'SuppliedName');
    const other = { Id: '500000000000002AAA' };
    expect([...held.foundIn('Frau Brandt hat angerufen', message)]).toEqual([lastKeyOf('Brandt')]);
    expect(held.foundIn('Frau Brandt hat angerufen', other).size).toBe(0);
    expect([...held.sendersApartIn('Frau Brandt hat angerufen', other)]).toEqual([
      lastKeyOf('Brandt'),
    ]);
  });

  it('finds that of whoever a field of the record names, with an address that proves it or not', () => {
    const held = new PeopleOfTheRun(true);
    const message = { ...CASE, SuppliedName: 'Jean Young-Durand', SuppliedEmail: '' };
    held.addWholeOf(message, 'SuppliedName');
    held.addWhole(CONTACT, 'Will Müller');
    for (const text of ['J. Young-Durand signe', 'M. Young-Durand', 'young durand']) {
      expect([...held.foundIn(text, message)], text).toEqual([lastKeyOf('Young-Durand')]);
    }
    for (const text of ['Müller signe', 'müller signe']) {
      expect([...held.foundIn(text, about(CONTACT))], text).toEqual([lastKeyOf('Müller')]);
    }
    held.addWhole(OTHER, 'Zyra Lindqvist');
    expect([...held.foundIn('rappeler zyra', about(OTHER))]).toEqual([aloneKeyOf('Zyra')]);
    expect([...held.foundIn('vu Müller-Dupont', about(CONTACT))]).toEqual([lastKeyOf('Müller')]);
    // The word it also is, and what another record says.
    expect(held.foundIn('A young man signe', message).size).toBe(0);
    expect(held.foundIn('young durand, müller', { Id: '500000000000002AAA' }).size).toBe(0);
  });

  it('finds that of whoever a field names by a title alone, or in one word', () => {
    for (const [name, last, text] of [
      ['M. Dupont', 'Dupont', 'dupont rappellera'],
      ['佐藤 健', '佐藤', '佐藤様より連絡'],
      ['佐藤健', '佐藤', '佐藤様より連絡'],
    ]) {
      const message = { ...CASE, SuppliedName: name, SuppliedEmail: '' };
      const held = new PeopleOfTheRun(true);
      held.addWholeOf(message, 'SuppliedName');
      held.addWhole(CONTACT, name);
      expect([...held.foundIn(text, message)], text).toEqual([lastKeyOf(last)]);
      expect([...held.foundIn(text, about(CONTACT))], text).toEqual([lastKeyOf(last)]);
      expect(held.has(lastKeyOf(last) ?? ''), name).toBe(true);
      const standard = new PeopleOfTheRun(false);
      standard.addWhole(CONTACT, name);
      expect(standard.foundIn(text, about(CONTACT)).size, name).toBe(0);
    }
  });

  it('looks for none in a run of the mode standard', () => {
    const held = run(false);
    expect(held.foundIn('Mme Lindqvist signale un colis perdu', about(CONTACT)).size).toBe(0);
    expect(held.doubtsIn('Mme Lindqvist signale un colis perdu', about(CONTACT)).size).toBe(0);
  });
});

describe('lastKeyOf', () => {
  it('is that of a last name however it is written, of a whole name its last words, and no other key', () => {
    expect(lastKeyOf('LINDQVIST')).toBe(lastKeyOf('Lindqvist'));
    expect(lastKeyOf('Garcia-López')).toBe(lastKeyOf('garcia lopez'));
    for (const name of ['Astrid Lindqvist', 'Lindqvist, Astrid', 'Mme Lindqvist']) {
      expect(lastKeysOfWhole(name), name).toEqual([lastKeyOf('Lindqvist')]);
    }
    expect(isALastKey(lastKeyOf('Lindqvist') ?? '')).toBe(true);
    for (const key of [aloneKeyOf('Lindqvist'), nameKeyOf('Astrid Lindqvist')]) {
      expect(isALastKey(key ?? '')).toBe(false);
    }
  });

  it('is none for a value that is no last name', () => {
    for (const value of [null, '', 'N/A', 'B', 12]) expect(lastKeyOf(value)).toBeUndefined();
    expect(lastKeysOfWhole('Astrid')).toEqual([]);
  });
});
