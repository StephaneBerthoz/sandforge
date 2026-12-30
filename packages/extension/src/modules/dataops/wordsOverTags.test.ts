import { describe, expect, it } from 'vitest';
import { RunNames } from './runNames.js';
import { linesReadIn, redactText, type KnownValue } from './textRedaction.js';
import { linesOverTags, withWordsOverTags, type LastBeginning } from './wordsOverTags.js';

const digest = (): string => 'a'.repeat(64);

/** The values of the record a text is of. */
const KNOWN: readonly KnownValue[] = [
  { original: 'Zélmirande', masked: 'Grace', field: 'FirstName' },
  { original: 'Quorvath', masked: 'Ashfield', field: 'LastName' },
  { original: 'zq@acme.example', masked: 'grace@example.invalid', field: 'Email' },
  { original: '06 12 34 56 78', masked: '+33639981234', field: 'Phone' },
  { original: '12 rue des Vorlatins', masked: null, field: 'MailingStreet' },
];

const names = new RunNames();
for (const [n, [first, last, madeFirst, madeLast]] of [
  ['Astrid', 'Lindqvist', 'Nora', 'Keller'],
  ['Jean Pierre', 'Vasseur', 'Hugo', 'Marchetti'],
  ['Rose', 'Waters', 'Ines', 'Ashbury'],
].entries()) {
  names.addPerson({ id: `00300000000000${n}AAA`, first, last }, () => ({
    first: madeFirst,
    last: madeLast,
  }));
}

/** A rich text of a record that points at nobody, as a run that anonymizes everything writes it. */
const redacted = (text: string, encoded = true): string =>
  redactText(text, { known: KNOWN, names: names.around({}), digest, machines: true, encoded });

describe('a name the tags of a rich text cut', () => {
  it.each([
    // Outlook marks so each word its dictionary lacks.
    [
      '<p>Vu Astrid <span class=SpellE>Lindqvist</span>, hier</p>',
      '<p>Vu Nora <span class=SpellE>Keller</span>, hier</p>',
    ],
    ['<p><b>Astrid</b> Lindqvist</p>', '<p><b>Nora</b> Keller</p>'],
    [
      '<span>Astrid</span> <span>Lindqvist</span> a dit',
      '<span>Nora</span> <span>Keller</span> a dit',
    ],
    ['<b>Lindqvist</b>, <i>Astrid</i>', '<b>Keller</b>, <i>Nora</i>'],
    ['<b>Jean Pierre</b>&nbsp;Vasseur', '<b>Hugo Marchetti</b>'],
    ['<b>Jean</b> <i>Pierre</i> Vasseur', '<b>Hugo Marchetti</b><i></i>'],
    ['Astrid Lind<b>qvist</b> ok', 'Nora Keller<b></b> ok'],
    [
      '<b>Mme Vasseur</b> Astrid <span class=SpellE>Lindqvist</span>',
      '<b>Mme Marchetti</b> Nora <span class=SpellE>Keller</span>',
    ],
    [
      'Astrid <a href="mailto:lindqvist@acme.example">Lindqvist</a>',
      'Nora <a href="mailto:redacted-aaaaaaaa@example.invalid">Keller</a>',
    ],
  ])('is found for someone else of the run: %s', (text, expected) => {
    expect(redacted(text)).toBe(expected);
  });

  it.each([
    ['<p>Vu Qu<b>orvath</b> hier</p>', '<p>Vu Ashfield<b></b> hier</p>'],
    ['<p>Vu <b>Q</b>uorvath hier</p>', '<p>Vu <b>Ashfield</b> hier</p>'],
    ['Z&eacute;<b>lmirande</b> Quorvath', 'Grace<b></b> Ashfield'],
    ['Zélmirande <b>Quor</b>vath', 'Grace <b>Ashfield</b>'],
    ['Écrire à zq@<b>acme</b>.example.', 'Écrire à grace@example.invalid<b></b>.'],
    ['zq@acme<b>.example</b> hier', 'grace@example.invalid<b></b> hier'],
    ['<b>zed</b>@acme.example', '<b>redacted-aaaaaaaa@example.invalid</b>'],
    ['Au 06 12 <b>34 56 78</b> ce soir', 'Au +33639981234<b></b> ce soir'],
    ['Au 06.12.<b>34.56</b>.78 ce soir', 'Au +33639981234<b></b> ce soir'],
    ['Au +33 <b>6 12 34 56 78</b> ce soir', 'Au +33639981234<b></b> ce soir'],
    ['Au +33<b>612345678</b> ce soir', 'Au +33639981234<b></b> ce soir'],
    ['12 rue <b>des Vorlatins</b>', '[REDACTED]<b></b>'],
  ])('is found for the record of the text: %s', (text, expected) => {
    expect(redacted(text)).toBe(expected);
  });

  it.each([
    ['<span class=SpellE>zq</span> (at) acme.example', '<span class=SpellE>@</span>'],
    ['<p>zq (at) <b>acme.example</b> ce soir</p>', '<p>@<b></b> ce soir</p>'],
    ['<p>zq (<i>at</i>) acme.example</p>', '<p>@<i></i></p>'],
    ['<b>zq</b> @ acme.example', '<b>@</b>'],
    ['<b>zq</b> &commat; acme.example', '<b>@</b>'],
    ['<b>zq</b> &#40;at&#41; acme.example', '<b>@</b>'],
    ['zq (at) acme <b>[dot]</b> example', '@<b></b>'],
    ['zq at acme <b>dot</b> example', '@<b></b>'],
    ['zq at <b>acme.example</b>', '@<b></b>'],
    ['zq <i>at</i> acme.example', '@<i></i>'],
  ])('is found where the sign of an address is spelled out beside a tag: %s', (text, expected) => {
    expect(redacted(text)).toBe(expected.replace('@', 'grace@example.invalid'));
  });

  it.each([
    '<b>Livraison</b> (at) noon',
    'le <b>point</b> sur la livraison',
    '<b>3</b> @ 5 EUR',
    '<p>meet at <b>acme.example</b></p>',
    '<b>Atelier</b> (atelier 2) <i>lundi</i>',
  ])('leaves what spells no address beside a tag: %s', (text) => {
    expect(redacted(text)).toBe(text);
  });

  it.each([
    [
      '<a href="https://x.example/p">https://x.example/p</a>Astrid <span>Lindqvist</span> a dit',
      '<a href="https://x.example/p">https://x.example/p</a>Nora <span>Keller</span> a dit',
    ],
    [
      '<b>www.x.example/<i>p</i></b>Astrid <span>Lindqvist</span>',
      '<b>www.x.example/<i>p</i></b>Nora <span>Keller</span>',
    ],
    [
      'https://x.example/in/<b>astrid</b>-lindqvist a dit',
      'https://x.example/in/<b>Nora-Keller</b> a dit',
    ],
    [
      '<a href="#">https://x.example/in/<b>astrid</b>-lindqvist</a>Quorvath',
      '<a href="#">https://x.example/in/<b>Nora-Keller</b></a>Ashfield',
    ],
  ])('is told from a link the tag closes, and found in one it cuts: %s', (text, expected) => {
    expect(redacted(text)).toBe(expected);
  });

  it('is what the verification of the run reads there', () => {
    const [read] = linesReadIn('<p>Astrid <span class=SpellE>Lindqvist</span></p>', true);
    expect(read).toContain('Astrid Lindqvist');
  });

  it('keeps each half in its tag where each is replaced by itself', () => {
    expect(redacted('<b>Zélmirande</b> <i>Quorvath</i>')).toBe('<b>Grace</b> <i>Ashfield</i>');
    expect(redacted('<b>Email</b>zq@acme.example<b>Tel</b>')).toBe(
      '<b>Email</b>grace@example.invalid<b>Tel</b>',
    );
    expect(redacted('Contact<b>Quorvath</b>')).toBe('Contact<b>Ashfield</b>');
  });

  it.each([
    '<td>Astrid</td><td>Lindqvist</td>',
    'Astrid<br>Lindqvist',
    '<p>Astrid</p><p>Lindqvist</p>',
    '<b>Astrid</b> a vu <b>Lindqvist</b>',
    '<p>When <b>rose</b> waters the garden</p>',
    '<p>The <b>waters</b> rose by 3 cm</p>',
    '<b>Quor</b> vath',
    '<b>Quor</b>vathel',
    '<span>12 345</span> <span>678 901</span> <span>234</span>',
    '<b>Total</b>12 <i>500</i> 000',
    '<b>Un</b> <i>appar</i>tement <b>vide</b>. <u>Oui</u>, non',
    '<b>arrive</b> @ <b>noon</b>',
  ])('leaves to the byte what names nobody: %s', (text) => {
    expect(redacted(text)).toBe(text);
  });

  it('is left as it was by rules someone wrote', () => {
    const text = '<p>Astrid <b>Lindqvist</b>, Qu<b>orvath</b></p>';
    expect(redacted(text, false)).toBe(text);
  });
});

describe('linesOverTags', () => {
  const tagsOf = (text: string): Array<{ index: number; found: string }> =>
    [...text.matchAll(/<[^>]*>/g)].map((match) => ({ index: match.index, found: match[0] }));
  const isInline = (tag: string): boolean => !/^<\/?p/.test(tag);
  const read = (text: string, lastBeginning: LastBeginning = () => 0): string[] =>
    linesOverTags(text, tagsOf(text), isInline, lastBeginning).map(({ text: said }) => said);

  it('reads a line without its tags, about each that may cut a name', () => {
    expect(read('<p>Vu <b>Ada</b> Lo hier</p><p>rien</p>')).toEqual(['Vu Ada Lo hier']);
  });

  it('reads none where nothing goes on over a tag', () => {
    expect(read('<p>Vu <b>Ada</b>.</p><p><b>Lo</b></p>', () => -1)).toEqual([]);
    expect(read('Vu <b>Ada</b> Lo', () => -1)).toEqual([]);
  });

  it('reads no number over a tag, but where one may begin', () => {
    expect(read('Le 2026<b>-12-01</b>, <b>34</b>,50 EUR', () => -1)).toEqual([]);
    expect(read('Vu zq12<b>34@acme.example</b>', () => -1)).toEqual(['Vu zq1234@acme.example']);
  });

  it('asks where a name may begin in the words before a tag, each word once', () => {
    const asked: string[] = [];
    read('Vu <b>Ada</b> Lo', (words) => {
      asked.push(words.trim());
      return -1;
    });
    expect(asked).toEqual(['Vu', 'Ada']);
  });

  it('writes what replaces a name in its first tag, and keeps every tag', () => {
    const text = '<i>Ada</i> <b>Lo</b>!';
    const [line] = linesOverTags(text, tagsOf(text), isInline, () => 0);
    const all = withWordsOverTags(
      text,
      [],
      [{ line, found: [{ start: 0, end: 6, replacement: 'X' }] }],
    );
    expect(all).toEqual([
      { start: 3, end: 6, replacement: 'X' },
      { start: 10, end: 11, replacement: '' },
      { start: 14, end: 16, replacement: '' },
    ]);
  });
});
