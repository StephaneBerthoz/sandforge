import { describe, expect, it } from 'vitest';
import { cpuTimer } from '../../test/cpuTime.js';
import { RunNames } from './runNames.js';
import { linesReadIn, redactText, type KnownValue } from './textRedaction.js';
import { changed } from './textReading.js';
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
  ['Jean-Élie', 'Le Vorlatin', 'Louis', 'Seguin'],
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
    ['<b>Jean Pierre</b>&nbsp;Vasseur', '<b>Hugo</b>&nbsp;Marchetti'],
    ['<b>Jean</b> <i>Pierre</i> Vasseur', '<b>Hugo</b><i></i> Marchetti'],
    ['Astrid&nbsp;<strong>Lindqvist</strong>', 'Nora&nbsp;<strong>Keller</strong>'],
    ['<b>A</b>strid Lindqvist', '<b>Nora</b> Keller'],
    ['<b>LINDQVIST</b>, <i>Astrid</i>', '<b>Keller</b>, <i>Nora</i>'],
    ['<b>Astrid</b> <i>Lind&shy;qvist</i>', '<b>Nora</b> <i>Keller</i>'],
    ['<b>Astrid</b> <i>Lindqv&#105;st</i>', '<b>Nora</b> <i>Keller</i>'],
    ['<b>Rose</b> <i>Waters</i> a dit', '<b>Ines</b> <i>Ashbury</i> a dit'],
    [
      '<b>Rose</b> <a href="https://x.example/a" title="Astrid Lindqvist">Waters</a>',
      '<b>Ines</b> <a href="https://x.example/a" title="Nora Keller">Ashbury</a>',
    ],
    [
      '<b>Astrid Lindqvist</b> et <b>Rose</b> <i>Waters</i>',
      '<b>Nora Keller</b> et <b>Ines</b> <i>Ashbury</i>',
    ],
    // What nothing shows, and what a mail program puts around a few words.
    ['Astrid <!-- a --> Lindqvist', 'Nora <!-- a --> Keller'],
    ['Astrid<!-- a --> <!-- b -->Lindqvist', 'Nora<!-- a --> <!-- b -->Keller'],
    [
      '<st1:PersonName>Astrid</st1:PersonName> <o:p>Lindqvist</o:p>',
      '<st1:PersonName>Nora</st1:PersonName> <o:p>Keller</o:p>',
    ],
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
    'Astrid<br/> Lindqvist',
    '<li>Astrid</li> <li>Lindqvist</li>',
    'Astrid <img src="x.png"> Lindqvist',
    '<table><tr><td><b>Astrid</b></td><td><b>Lindqvist</b></td></tr></table>',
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

  it.each([
    [
      '<label>Contact</label><b>Astrid</b> <b>Lindqvist</b><i>Client</i>',
      '<label>Contact</label><b>Nora</b> <b>Keller</b><i>Client</i>',
    ],
    ['<b>Ref12</b><b>Astrid</b> Lindqvist', '<b>Ref12</b><b>Nora</b> Keller'],
    [
      '<span>Rose</span> <span>Waters</span><span>06 12 34 56 78</span>',
      '<span>Ines</span> <span>Ashbury</span><span>+33639981234</span>',
    ],
    ['Lindqvist<b>Astrid</b> Lindqvist', 'Keller<b>Nora</b> Keller'],
    ['Waters<b>Rose Waters</b>', 'Ashbury<b>Ines Ashbury</b>'],
    // A tag alone between its two names too.
    [
      '<b>Contact</b><i>Astrid</i><i>Lindqvist</i><b>Tel</b>',
      '<b>Contact</b><i>Nora</i><i>Keller</i><b>Tel</b>',
    ],
    ['<b>Astrid</b><b>Lindqvist</b>', '<b>Nora</b><b>Keller</b>'],
    // One a tag cuts, right beside it.
    ['<b>Contact</b><b>As</b>trid Lindqvist', '<b>Contact</b><b>Nora</b> Keller'],
    [
      '<b>Contact</b>Astrid&nbsp;Lind<i>qvi</i>st<b>Tel</b>',
      '<b>Contact</b>Nora&nbsp;Keller<i></i><b>Tel</b>',
    ],
    // One it cuts within the second word of a first or of a last name of two.
    [
      '<b>Contact</b>Jean-É<i>lie</i> Le Vorla<i>tin</i><b>Tel</b>',
      '<b>Contact</b>Louis<i></i> Seguin<i></i><b>Tel</b>',
    ],
    ['<b>Ref12</b>Le Vor<b>latin</b>, Jean-<i>Élie</i>', '<b>Ref12</b>Seguin<b></b>, Louis<i></i>'],
    ['Jean-Élie Le<b></b><i>Vorlatin</i><b>Tel</b>', 'Louis<b></b><i>Seguin</i><b>Tel</b>'],
    // Said twice in a row: neither is lost to what the end of one and the start of the other read as.
    [
      '<b>Ref12</b>Lind<i>qvist</i> Astrid<i>. Lindqvist</i> <u>Astrid</u>',
      '<b>Ref12</b>Keller<i></i> Nora<i>. Keller</i> <u>Nora</u>',
    ],
  ])('is found beside a label that a tag alone parts from it: %s', (text, expected) => {
    expect(redacted(text)).toBe(expected);
  });

  it.each([
    ['<b>Contact</b>Mme Lindqvist a dit', '<b>Contact</b>Mme Keller a dit'],
    [
      '<b>Contact</b><span>Mme <i>Waters</i></span>',
      '<b>Contact</b><span>Mme <i>Ashbury</i></span>',
    ],
    // A title a tag cuts is one still.
    ['Contact M<sup>me</sup> Waters', 'Contact M<sup>me</sup> Ashbury'],
    ['M<sup>me</sup> <b>Waters</b> a dit', 'M<sup>me</sup> <b>Ashbury</b> a dit'],
  ])('is found alone after a title that a tag parts from a label: %s', (text, expected) => {
    expect(redacted(text)).toBe(expected);
  });

  it.each([
    [
      'le colis Le Vorlatin, <i>Jean-Élie</i><b>Contact</b>Livraison demain',
      'le colis Seguin, <i>Louis</i><b>Contact</b>Livraison demain',
    ],
    ['Mme Lindqvist <i>Astrid</i><b>Tel</b>', 'Mme Keller <i>Nora</i><b>Tel</b>'],
    ['vu Lindqvist As<i>trid</i><b>Tel</b>demain', 'vu Keller Nora<i></i><b>Tel</b>demain'],
    [
      'Lindqvist Astrid<b>Tel</b><u>Waters</u> Rose<b>Tel</b>',
      'Keller Nora<b>Tel</b><u>Ashbury</u> Ines<b>Tel</b>',
    ],
  ])('takes no label with it that a tag alone parts from it: %s', (text, expected) => {
    expect(redacted(text)).toBe(expected);
  });

  it('is written once, within the words it stands for, beside a link or the same name', () => {
    const people = new RunNames();
    for (const [n, [first, last, madeFirst, madeLast]] of [
      ['Marie', 'Dupont', 'Nora', 'Keller'],
      ['Emma', 'Rose', 'Ines', 'Ashbury'],
      ['Adèle', 'Petit', 'Lise', 'Fontaine'],
      ['Grace', 'May', 'Hugo', 'Marchetti'],
    ].entries()) {
      people.addPerson({ id: `00300000000000${n}AAA`, first, last }, () => ({
        first: madeFirst,
        last: madeLast,
      }));
    }
    const of = (text: string): string =>
      redactText(text, { names: people.around({}), digest, machines: true, encoded: true });
    expect(of('https://x.example/in/marie-dupont<!-- x -->Marie a dit')).toBe(
      'https://x.example/in/Nora-Keller<!-- x -->Marie a dit',
    );
    expect(of('<b>Emma</b> Rose. PETIT Rose Adèle Ferrancourt')).toBe(
      '<b>Ines</b> Ashbury. PETIT Rose Adèle Ferrancourt',
    );
    expect(of('<b>Grace</b> May Grace <i>May</i>')).toBe(
      '<b>Hugo</b> Marchetti Hugo <i>Marchetti</i>',
    );
  });

  it.each([
    ['As<wbr>trid <b>Lindqvist</b>', 'Nora <b>Keller</b>'],
    ['As\u00adtrid <b>Lindqvist</b>', 'Nora <b>Keller</b>'],
    ['As&shy;trid <b>Lindqvist</b>', 'Nora <b>Keller</b>'],
    ['<b>Contact</b>Lind<wbr>qvist <i>Astrid</i>', '<b>Contact</b>Keller <i>Nora</i>'],
    ['<b>Astrid</b>\u200b <i>Lindqvist</i>', '<b>Nora</b>\u200b <i>Keller</i>'],
    ['<b>Astrid</b>&nbsp;<wbr>Lindqvist', '<b>Nora</b>&nbsp;<wbr>Keller'],
    ['<b>Contact</b>As\u00adtrid<i>Lindqvist</i>', '<b>Contact</b>Nora<i>Keller</i>'],
  ])('is found where a sign nobody sees stands beside a tag: %j', (text, expected) => {
    expect(redacted(text)).toBe(expected);
  });

  it('is whom the rest of the text names by their first name', () => {
    expect(redacted('<p>Bonjour <b>Astrid</b> Lindqvist,</p><p>Merci Astrid.</p>')).toBe(
      '<p>Bonjour <b>Nora</b> Keller,</p><p>Merci Nora.</p>',
    );
  });

  it('is left as it was by rules someone wrote', () => {
    const text = '<p>Astrid <b>Lindqvist</b>, Qu<b>orvath</b></p>';
    expect(redacted(text, false)).toBe(text);
  });
});

describe('the values of the elements of a payload', () => {
  const read = (text: string): string =>
    redactText(text, { digest: () => '0'.repeat(64), machines: true, encoded: true });

  it('are each read by itself, but for the parts of a phone and those of a number that proves what it is', () => {
    for (const text of [
      '<Qty>5</Qty><OrderId>7004512345</OrderId>',
      '<Total>100000</Total> <Tax>20000</Tax>',
      '<x>12</x><y>34</y><z>56</z><u>78</u><v>90</v>',
    ]) {
      expect(read(text)).toBe(text);
    }
    expect(read('<Tax>20000</Tax><Phone>0612345678</Phone><Mobile>0712345678</Mobile>')).toMatch(
      /^<Tax>20000<\/Tax><Phone>\+3363998\d{4}<\/Phone><Mobile>\+3363998\d{4}<\/Mobile>$/,
    );
    expect(read('<AreaCode>212</AreaCode><Number>5550199</Number>')).toMatch(
      /^<AreaCode>\+3363998\d{4}<\/AreaCode><Number><\/Number>$/,
    );
    expect(read('<a>4111</a><b>1111</b><c>1111</c><d>1111</d>')).toBe(
      '<a>[CARD NUMBER]</a><b></b><c></c><d></d>',
    );
    // A page shows these with nothing between them.
    expect(read('<b>06</b><i>12345678</i>')).toMatch(/^<b>\+3363998\d{4}<\/b><i><\/i>$/);
  });

  it('are parted at once, however many there are', () => {
    const text = '<Qty>5</Qty><OrderId>7004512345</OrderId>'.repeat(3000);
    const start = performance.now();
    expect(read(text)).toBe(text);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe('linesOverTags', () => {
  const tagsOf = (text: string): Array<{ index: number; found: string }> =>
    [...text.matchAll(/<[^>]*>/g)].map((match) => ({ index: match.index, found: match[0] }));
  const isInline = (tag: string): boolean => !/^<\/?p/.test(tag);
  const isAda = (word: string): boolean => word === 'Ada';
  const read = (text: string, lastBeginning: LastBeginning = () => 0): string[] =>
    linesOverTags(text, tagsOf(text), isInline, lastBeginning, isAda).map(({ text: said }) => said);

  it('reads a line without its tags, about each that may cut a name', () => {
    expect(read('<p>Vu <b>Ada</b> Lo hier</p><p>rien</p>')).toEqual(['Vu Ada Lo hier']);
  });

  it('reads one in both ways where a tag alone stands between two words of no name', () => {
    expect(read('<p>Nom<b>Zoe</b> Lo</p>')).toEqual(['NomZoe Lo', 'Nom |||| Zoe Lo']);
    expect(read('<p>Nom</b><b>Zoe</b> Lo</p>')).toEqual(['NomZoe Lo', 'Nom |||| Zoe Lo']);
    expect(read('<p>A<b>d</b>a Lo</p>')).toEqual(['Ada Lo']);
  });

  it('reads them as two alone where one is a name, but within an address or a link', () => {
    expect(read('<p>Nom<b>Ada</b> Lo</p>')).toEqual(['Nom |||| Ada Lo']);
    // One a tag cuts among them.
    expect(read('<p>Nom<b>A</b>da<i>Lo</i></p>')).toEqual(['Nom |||| Ada |||| Lo']);
    expect(read('<p>Nom<b>Zoe</b><i>Ada</i> Lo</p>')).toEqual([
      'NomZoe |||| Ada Lo',
      'Nom |||| Zoe |||| Ada Lo',
    ]);
    expect(read('<p>Ada<b>lo</b>@acme.example</p>')).toEqual(['Ada |||| lo@acme.example']);
    expect(read('<p>ada<b>lo</b>@acme.example</p>')).toEqual(['adalo@acme.example']);
    expect(read('<p>x.example/Ada<b>lo</b></p>')).toEqual(['x.example/Adalo']);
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

  /** What the only line of a text becomes once `found` is replaced there. */
  const written = (text: string, start: number, end: number, replacement: string): string => {
    const [line] = linesOverTags(text, tagsOf(text), isInline, () => 0, isAda);
    const all = withWordsOverTags(text, [], [{ line, found: [{ start, end, replacement }] }]);
    return changed(text, all);
  };

  it('writes each word of what replaces a name where one of its words stands, and keeps every tag', () => {
    const text = '<i>Ada</i> <b>Lo</b>!';
    expect(written(text, 0, 6, 'Zoe Ray')).toBe('<i>Zoe</i> <b>Ray</b>!');
    // The last takes what is left of the name; a word left with nothing goes with its space.
    expect(written(text, 0, 6, 'Zoe Van Ray')).toBe('<i>Zoe</i> <b>Van Ray</b>!');
    expect(written(text, 0, 6, 'X')).toBe('<i>X</i><b></b>!');
    expect(written('<i>Ada</i> <b>May</b> <u>Lo</u>', 0, 10, 'Zoe Ray')).toBe(
      '<i>Zoe</i><b></b> <u>Ray</u>',
    );
    expect(written(text, 0, 6, '[CARD NUMBER]')).toBe('<i>[CARD NUMBER]</i><b></b>!');
  });

  it('costs no more a name however many a line of a million characters holds', () => {
    const text = '<b>Ada</b> <i>Lo</i> '.repeat(50_000);
    const tags = tagsOf(text);
    const worked = cpuTimer();
    const lines = linesOverTags(text, tags, isInline, () => 0, isAda).map((line) => ({
      line,
      found: [...line.text.matchAll(/Ada Lo/g)].map(({ index }) => ({
        start: index,
        end: index + 6,
        replacement: 'Zoe Ray',
      })),
    }));
    const all = withWordsOverTags(text, [], lines);
    expect(worked()).toBeLessThan(4_000);
    expect(all).toHaveLength(100_000);
  });
});
