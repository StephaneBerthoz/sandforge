/**
 * The forms a text writes personal data in, each once a tag of a rich text
 * touches it: beside it, within it, or between it and what a page shows right
 * against it. In a long text and in a field of one line, which are read apart.
 */
import { describe, expect, it } from 'vitest';
import { cpuTimer } from '../../test/cpuTime.js';
import { RunNames } from './runNames.js';
import { redactShortText } from './shortTextRedaction.js';
import { redactText, type KnownValue, type RedactionOptions } from './textRedaction.js';

/** The values of the record a text is of. */
const KNOWN: readonly KnownValue[] = [
  { original: 'Zélmirande', masked: 'Grace', field: 'FirstName' },
  { original: 'Quorvath', masked: 'Ashfield', field: 'LastName' },
  { original: 'zq@acme.example', masked: 'grace@example.invalid', field: 'Email' },
  { original: '06 12 34 56 78', masked: '+33639981234', field: 'Phone' },
];

const names = new RunNames();
for (const [n, [first, last, madeFirst, madeLast]] of [
  ['Astrid', 'Lindqvist', 'Nora', 'Keller'],
  ['Rose', 'Waters', 'Ines', 'Ashbury'],
].entries()) {
  names.addPerson({ id: `00300000000000${n}AAA`, first, last }, () => ({
    first: madeFirst,
    last: madeLast,
  }));
}

const OPTIONS: RedactionOptions = {
  known: KNOWN,
  names: names.around({}),
  digest: () => 'a'.repeat(64),
  machines: true,
  encoded: true,
};

/** What a text becomes in a long field, then in one of one line. */
const bothOf = (text: string): string[] => [
  redactText(text, OPTIONS),
  redactShortText(text, OPTIONS),
];

const isReplaced = (text: string, expected: string): void => {
  expect(bothOf(text)).toEqual([expected, expected]);
};

/** An address that is of nobody the run holds, once replaced. */
const OTHER = 'redacted-aaaaaaaa@example.invalid';

describe('a last name after its title, right after a tag', () => {
  it.each([
    ['a number in a label', '<label>Dossier 12</label>Mme @ a dit'],
    ['a number before a comment', 'Dossier 12<!-- x -->Mme @ a dit'],
    ['a date', '<time>12/03/2026</time>Mme @ a dit'],
    ['a reference in a label', '<label>Ref12</label>Mme @ a dit'],
    ['a reference in a link', '<a href="#">Ref12</a>Mme @ a dit'],
    ['a number in bold', '<b>12</b>Mme @ a dit'],
    ['a number in a span', '<span>12</span>Mme @ a dit'],
    ['a number in a link', '<a href="#">12</a>Mme @ a dit'],
    ['a title in a tag of its own', '<b>Mme</b><i>@</i> a dit'],
    ['a title a tag cuts', 'M<sup>me</sup> @ a dit'],
    ['a title a tag cuts after its first letter', '<b>D</b>r. @ a dit'],
    ['a title a comment cuts', 'M<!-- x -->me @ a dit'],
  ])('is replaced: %s', (_, text) => {
    isReplaced(text.replace('@', 'Waters'), text.replace('@', 'Ashbury'));
  });

  it('is replaced after a phone, which is too', () => {
    isReplaced('<b>07 11 22 33 44</b>Mme Waters', '<b>+33639981530</b>Mme Ashbury');
  });

  it('leaves the word a tag cuts after it', () => {
    isReplaced('Mme Waters R<b>ef</b> 12', 'Mme Ashbury R<b>ef</b> 12');
  });
});

describe('a first and a last name parted by an entity between two tags', () => {
  it.each([
    ['a space', ['&ensp;', '&emsp;', '&thinsp;', '&#8194;', '&#x2002;', '&#8201;', '&#x202F;']],
    ['a no-break space', ['&nbsp;', '&#160;', '&#xA0;', '&#8239;']],
    ['a tab or a line feed', ['&Tab;', '&#9;', '&#x9;', '&#10;', '&#xA;']],
    ['a dot in the middle, a bullet or an ellipsis', ['&middot;', '&#183;', '&bull;', '&#8226;']],
    ['an ellipsis', ['&hellip;', '&#8230;', '&#x2026;']],
    ['a quotation mark', ['&laquo;', '&#171;', '&#xAB;']],
    ['a dash', ['&ndash;', '&mdash;', '&#8211;', '&#8212;', '&#x2014;']],
    ['a comma', ['&comma;', '&#44;', '&#x2C;']],
  ])('is replaced over %s', (_, entities) => {
    for (const entity of entities) {
      isReplaced(`<b>Lindqvist</b>${entity}<b>Astrid</b>`, `<b>Keller</b>${entity}<b>Nora</b>`);
    }
  });

  it('is replaced over an apostrophe, and in a name a tag cuts besides', () => {
    for (const entity of ['&rsquo;', '&#39;', '&#x27;', '&apos;']) {
      for (const said of bothOf(`<b>Astrid</b>${entity}<b>Lindqvist</b>`)) {
        expect(said, entity).not.toMatch(/Astrid|Lindqvist/);
      }
    }
    isReplaced('<b>Astrid</b>&thinsp;<b>Lind</b>qvist', '<b>Nora</b>&thinsp;<b>Keller</b>');
  });
});

describe('a name right beside an address, with a tag alone between them', () => {
  const MADE = 'grace@example.invalid';
  it.each([
    ['Astrid Lind<b>qvist</b><label>@</label>', 'Nora Keller<b></b><label>@</label>'],
    ['Astrid Lind<b>qvist</b><!-- x -->@', 'Nora Keller<b></b><!-- x -->@'],
    [
      'A<b>strid</b> Lindqvist<a href="mailto:@">@</a>',
      'Nora<b></b> Keller<a href="mailto:@">@</a>',
    ],
    ['<b>Astrid</b> <b>Lindqvist</b><b>@</b>', '<b>Nora</b> <b>Keller</b><b>@</b>'],
    ['<b>Lind</b>qvist, Astrid<span>@</span>', '<b>Keller</b>, Nora<span>@</span>'],
    ['Mme Lind<b>qvist</b><span>@</span>', 'Mme Keller<b></b><span>@</span>'],
    ['<label>@</label>Astrid <b>Lindqvist</b>', '<label>@</label>Nora <b>Keller</b>'],
    ['@<span>Astrid</span> Lind<i>qvist</i>', '@<span>Nora</span> Keller<i></i>'],
    ['<b>@</b><i>As</i>trid Lindqvist', '<b>@</b><i>Nora</i> Keller'],
  ])('is written outside it: %s', (text, expected) => {
    isReplaced(text.replaceAll('@', 'zq@acme.example'), expected.replaceAll('@', MADE));
  });

  it.each([
    ['zq@acme<b>.example</b>Astrid Lindqvist', `${MADE}<b></b>Nora Keller`],
    ['Email<i>zq@acme</i>.example<b>Astrid Lindqvist</b>', `Email<i>${MADE}</i><b>Nora Keller</b>`],
    ['zed@acme<b>.example</b>Rose Waters', `${OTHER}<b></b>Ines Ashbury`],
    ['astrid.lind<b>qvist@acme.example</b>Rose Waters', `${OTHER}<b></b>Ines Ashbury`],
    ['<b>Rose Wa</b>ters<i>zed@acme.example</i>', `<b>Ines Ashbury</b><i>${OTHER}</i>`],
  ])('is replaced where a tag cuts one of the two: %s', (text, expected) => {
    isReplaced(text, expected);
  });

  it.each([
    ['jean.val<b>jean@acme.example</b>', `${OTHER}<b></b>`],
    ['jean<b>.valjean@acme.example</b>', `${OTHER}<b></b>`],
    ['<b>Email</b>ast<i>rid.lindqvist@acme.example</i>', `<b>Email</b>${OTHER}<i></i>`],
    ['<b>Contact</b>val<i>jean@acme.example</i>', `<b>Contact</b>${OTHER}<i></i>`],
    ['zed@acme.co<b>.uk</b> le colis', `${OTHER}<b></b> le colis`],
    // None takes the word a label is.
    ['Contactez-nous<b>zed@acme.example</b>', `Contactez-nous<b>${OTHER}</b>`],
    ['mail<b>zed@acme.example</b>', `mail<b>${OTHER}</b>`],
    ['zed@acme<b>.example</b>Contact', `${OTHER}<b></b>Contact`],
  ])('leaves none of an address a tag cuts: %s', (text, expected) => {
    isReplaced(text, expected);
  });
});

describe('a form of a plain text a tag touches', () => {
  it.each([
    ['login <b>alindqvist</b>', 'login <b>nkeller</b>'],
    ['<b>login</b> alindqvist', '<b>login</b> nkeller'],
    ['<b>Username</b>: alindqvist', '<b>Username</b>: nkeller'],
    ['lo<b>gin</b> alind<i>qvist</i>', 'lo<b>gin</b> nkeller<i></i>'],
    ['@<b>alindqvist</b>', '@<b>nkeller</b>'],
    ['Monsi<b>eur Waters</b> a dit', 'Monsi<b>eur Ashbury</b> a dit'],
    ['<b>Lindqvist</b> (Astrid)', '<b>Keller</b> (Nora)'],
    ['<b>Astrid</b> / <b>Lindqvist</b>', '<b>Nora</b> / <b>Keller</b>'],
    ['<b>Lindqvist</b>; Astrid', '<b>Keller</b>; Nora'],
    ['<b>Astrid</b> | <b>Lindqvist</b>', '<b>Nora</b> | <b>Keller</b>'],
    ['<b>Lindqvist</b> – <b>Astrid</b>', '<b>Keller</b> – <b>Nora</b>'],
    ['<b>Astrid :</b> <b>Lindqvist</b>', '<b>Nora :</b> <b>Keller</b>'],
    ['https://x.example/<b>in/astrid-lindqvist</b>', 'https://x.example/<b>in/Nora-Keller</b>'],
    ['<b>https://x.example/in/ast</b>rid-lindqvist', '<b>https://x.example/in/Nora-Keller</b>'],
    // With a word a tag alone parts from it.
    [
      '<b>Contact</b><i>http<u>s://x.example/in/a</u>strid-lindqvist</i>',
      '<b>Contact</b><i>http<u>s://x.example/in/Nora-Keller</u></i>',
    ],
    ['<b>Contact</b>Mm<i>e</i> Waters', '<b>Contact</b>Mm<i>e</i> Ashbury'],
    ['Astrid Lind<b>qvist</b><i>Astrid Lindqvist</i>', 'Nora Keller<b></b><i>Nora Keller</i>'],
  ])('is found as it is there: %s', (text, expected) => {
    isReplaced(text, expected);
  });

  it.each([
    [
      '<a href=https://x.example/in/astrid-lindqvist>x</a>',
      '<a href=https://x.example/in/Nora-Keller>x</a>',
    ],
    ['<img alt=Quorvath src=a.png>', '<img alt=Ashfield src=a.png>'],
    ['<Astrid Lindqvist>', '<Nora Keller>'],
    ['From: <Lindqvist, Astrid>', 'From: <Keller, Nora>'],
    ['<!-- <b>Astrid</b> <i>Lindqvist</i> -->', '<!-- <b>Nora</b> <i>Keller</i> -->'],
  ])('is found in what a tag says, and in words between brackets: %s', (text, expected) => {
    isReplaced(text, expected);
  });
});

describe('a number that stands before a phone or a card, a tag between them', () => {
  const PHONE = '07 11 22 33 44';
  const [MADE] = /\+\d+/.exec(redactText(PHONE, OPTIONS))!;
  it.each([
    ['a square metre', '12 m<sup>2</sup> @'],
    ['a note after a word', 'Garantie<sup>1</sup> @'],
    ['a count in bold', 'Dossier <b>12</b> @'],
    ['a count right after its word', 'Dossier<b>12</b> @'],
    ['a count with its space', 'Dossier <b>12 </b>@'],
    ['a postal code', '<b>75011</b> @'],
    ['a date', 'le <b>12/03/2026</b> @'],
    ['a count right before it', 'Ref <b>12</b>@'],
  ])('stays: %s', (_, text) => {
    isReplaced(text.replace('@', PHONE), text.replace('@', MADE));
  });

  it('stays, the last name before a note replaced', () => {
    isReplaced(`Mme Waters<sup>1</sup> ${PHONE}`, `Mme Ashbury<sup>1</sup> ${MADE}`);
  });

  it('stays after a word, raised, before a number that proves nothing', () => {
    expect(redactText('CO<sub>2</sub> 612 345 678', OPTIONS)).toMatch(/^CO<sub>2<\/sub> \+\d+$/);
  });

  it.each([
    'Tel <b>07</b> 11 22 33 44',
    'Tel <b>+33</b> 7 11 22 33 44',
    'Tel<sup>07</sup> 11 22 33 44',
  ])('is replaced with it where it begins it: %s', (text) => {
    for (const said of bothOf(text)) expect(said).not.toMatch(/11|22/);
  });
});

describe('what a part of a rich text holds beside a name a tag cuts', () => {
  const PHONE = '07 11 22 33 44';
  const [MADE] = /\+\d+/.exec(redactText(PHONE, OPTIONS))!;

  it('is replaced, a phone past what is read with the name among it', () => {
    const particle = new RunNames();
    particle.addPerson(
      { id: '003000000000009AAA', first: 'Jean-Élie', last: 'Le Vorlatin' },
      () => ({
        first: 'Hugo',
        last: 'Stone',
      }),
    );
    const [before, after] = ['voir https://x.example/in/jean-elie-le<b>', '</b>'];
    for (const read of [redactText, redactShortText]) {
      const said = read(`${before}vorlatin LE VORLATIN Jean-Élie ${PHONE}${after}`, {
        ...OPTIONS,
        names: particle.around({}),
      });
      expect(said).toContain(`Stone Hugo ${MADE}</b>`);
      expect(said).not.toMatch(/vorlatin/i);
    }
  });

  it('is replaced, said again after a full name its line reads the end of alone', () => {
    const particle = new RunNames();
    particle.addPerson(
      { id: '003000000000009AAA', first: 'Jean-Élie', last: 'Le Vorlatin' },
      () => ({
        first: 'Hugo',
        last: 'Stone',
      }),
    );
    const text = 'Jean-Élie Le Vorlatin Jean-Élie et Pierre Le Vorlat<b>i</b>n';
    for (const read of [redactText, redactShortText]) {
      expect(read(text, { ...OPTIONS, names: particle.around({}) })).toMatch(
        /^Hugo Stone Hugo et \S+ Stone<b><\/b>$/,
      );
    }
  });

  it('is replaced whole where its line alone reads the two names, "_Rose_Waters" beside another word', () => {
    const about = names.around({ Id: '003000000000001AAA' });
    const text = 'Scan<b>_Rose_Waters.pdf</b>, le colis';
    for (const read of [redactText, redactShortText]) {
      expect(read(text, { ...OPTIONS, names: about })).toBe(
        'Scan<b>_Ines_Ashbury.pdf</b>, le colis',
      );
    }
  });
});

describe('a tag no list of a page holds', () => {
  it.each([
    ['of another namespace', '<h:em>@</h:em> <h:em>#</h:em>'],
    ['of a component', '<x-foo>@</x-foo> #'],
    ['a button', '<button>@</button> <button>#</button>'],
    ['a gloss', '<ruby>@</ruby> #'],
    ['a drawing', '<svg>@</svg> #'],
    ['a quote and a key', '<q>@</q> <kbd>#</kbd>'],
    ['a condition of Word', '<![if !supportLists]>@<![endif]> #'],
    ['an instruction of Word', '<?xml:namespace prefix = o />@ <?xml:namespace prefix = o />#'],
  ])('ends no line: %s', (_, text) => {
    const said = (first: string, last: string): string =>
      text.replace('@', first).replace('#', last);
    isReplaced(said('Astrid', 'Lindqvist'), said('Nora', 'Keller'));
  });
});

describe('a number a tag cuts', () => {
  it.each([
    ['carte <b>4111</b> 1111 1111 1111', 'carte <b>[CARD NUMBER]</b>'],
    ['carte <b>4111</b> <b>1111</b> 1111 <b>1111</b>', 'carte <b>[CARD NUMBER]</b><b></b><b></b>'],
    ['carte 4111 1111 <b>1111 1111 12/03/2026</b>', 'carte [CARD NUMBER]<b> 12/03/2026</b>'],
    ['FR76 3000 6000 <b>0112 3456</b> 7890 189 le 12', '[IBAN]<b></b> le 12'],
    ['<b>FR76 3000 6000 0112 3456</b> 7890 189 12/03/2026', '<b>[IBAN]</b> 12/03/2026'],
    ['FR<b>76 3000 6000 0112 3456 7890 189</b>', '[IBAN]<b></b>'],
    ['NIR <b>1 85 05 78</b> 006 084 91', 'NIR <b>[SSN]</b>'],
    ['SSN 123-<b>45</b>-6789', 'SSN [SSN]<b></b>'],
    ['tel <b>07 11</b> 22 33 44', 'tel <b>+33639981530</b>'],
    ['tel 07 1<b>1 22 33 44</b>', 'tel +33639981530<b></b>'],
    ['+<b>33 7 11 22 33 44</b>', '+33639981530<b></b>'],
    // One a tag raises some digits of, which is no note.
    ['tel 07 1<sup>1 22 33 44</sup>', 'tel +33639981530<sup></sup>'],
    ['tel 07 1<sup>1</sup> 22 33 44', 'tel +33639981530<sup></sup>'],
    ['carte 4111 1111 1<sup>111</sup> 1111', 'carte [CARD NUMBER]<sup></sup>'],
    // Its letters are no word a note is raised after.
    ['IBAN FR<sup>76</sup> 3000 6000 0112 3456 7890 189', 'IBAN [IBAN]<sup></sup>'],
    ['IBAN FR<sup>7</sup>6 3000 6000 0112 3456 7890 189', 'IBAN [IBAN]<sup></sup>'],
    ['IBAN DE<sub>89</sub>370400440532013000', 'IBAN [IBAN]<sub></sub>'],
    // One a tag alone parts from a word, or from another number.
    ['<b>Contact</b>07 1<i>1 22 33 44</i>', '<b>Contact</b>+33639981530<i></i>'],
    ['Mme Lind<b>qvist</b>07 11<i> 22 33 44</i>', 'Mme Keller<b></b>+33639981530<i></i>'],
    ['<b>Client</b>FR7<i>6 3000 6000 0112 3456 7890 189</i>', '<b>Client</b>[IBAN]<i></i>'],
    ['<b>07 11 22 33 44</b>4111 1<i>111 1111 1111</i>', '<b>+33639981530</b>[CARD NUMBER]<i></i>'],
  ])('is replaced whole: %s', (text, expected) => {
    isReplaced(text, expected);
  });

  it.each([
    '<b>12</b> 500 <i>000</i> pièces',
    'Total <b>1 250</b> <i>500</i> 12 EUR',
    '<b>Commande</b> 4500 <i>1234</i> 77',
    '<b>2026</b>-12-01 10:30',
  ])('leaves an amount, a date and a reference beside a tag: %s', (text) => {
    isReplaced(text, text);
  });

  it.each(['2', '12', '1, 2', '<a href="#n2">2</a>'])(
    'leaves the note a tag raises after a number: %s',
    (note) => {
      const amount = `12 500 000<sup>${note}</sup>`;
      expect(redactShortText(amount, OPTIONS)).toBe(amount);
      isReplaced(`07 11 22 33 44<sup>${note}</sup>`, `+33639981530<sup>${note}</sup>`);
      isReplaced(`07 11 22 33 44<sub>${note}</sub> le 12`, `+33639981530<sub>${note}</sub> le 12`);
    },
  );
});

describe('a phone of the record that proves nothing by itself, cut by a tag', () => {
  const options = {
    ...OPTIONS,
    known: [{ original: '0171/1234567', masked: '+33639980001', field: 'Phone' }],
  };

  it.each([
    ['0171/1234<sup>567</sup>', '+33639980001<sup></sup>'],
    ['Tel 0171/12345<sup>67</sup> le 12', 'Tel +33639980001<sup></sup> le 12'],
    ['Tel 0171/1234<b>5<sup>67</sup></b>', 'Tel +33639980001<b><sup></sup></b>'],
    // Beside a count, after a word that says any digits are a phone.
    ['Tel 12 0171/1<b>23</b>4567', 'Tel 12 +33639980001<b></b>'],
    ['Tel 12 0171/1234<a>567</a>', 'Tel 12 +33639980001<a></a>'],
    ['Tel <b>12</b> 0171/1<i>23</i>4567 le 12', 'Tel <b>12</b> +33639980001<i></i> le 12'],
    // A note after it is none of it.
    ['0171/1234567<sup>2</sup>', '+33639980001<sup>2</sup>'],
    ['0171/1234567<sup>12</sup> le 12', '+33639980001<sup>12</sup> le 12'],
  ])('goes whole, a note after it staying: %s', (text, expected) => {
    expect(redactText(text, options)).toBe(expected);
    expect(redactShortText(text, options)).toBe(expected);
  });
});

describe('what a plain text is replaced for, whatever its tags', () => {
  /** A fixed sequence, so that a failure plays again. */
  const sequence = (from: number): (() => number) => {
    let seed = from;
    return () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
      return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
    };
  };
  const SAID = [
    ...['Astrid Lindqvist', 'LINDQVIST Astrid', 'Lindqvist, Astrid', 'Lindqvist (Astrid)'],
    ...['Astrid / Lindqvist', 'Lindqvist; Astrid', 'Astrid | Lindqvist', 'AstridLindqvist'],
    ...['Mme Waters', 'Monsieur Waters', 'login: alindqvist', '@alindqvist', 'Zélmirande Quorvath'],
    ...['astrid.lindqvist@acme.example', 'zq@acme.example', '06 12 34 56 78', '+33 7 11 22 33 44'],
    ...['carte 4111 1111 1111 1111', 'FR76 3000 6000 0112 3456 7890 189', '1 85 05 78 006 084 91'],
    ...['https://x.example/in/astrid-lindqvist', 'CV_Astrid_Lindqvist.pdf'],
  ];
  const WORDS = ['Bonjour', 'le', 'colis', '12', 'a dit', 'Contact', 'hier,', 'Ref 12', '(urgent)'];
  const TAGS = ['b', 'i', 'span', 'a', 'label', 'x-foo', 'font', 'button', 'sup'];
  const REAL =
    /astrid|lindqvist|waters|quorvath|zélmirande|acme|\d{2} \d{2} \d{2}|1111|3456|006 084/i;

  /** A text of a few words, as it is and with tags and entities anywhere in it. */
  const written = (random: () => number): { plain: string; rich: string } => {
    const pick = <T>(all: readonly T[]): T => all[Math.floor(random() * all.length)];
    const words = Array.from({ length: 1 + Math.floor(random() * 3) }, () => pick(WORDS));
    words.splice(Math.floor(random() * (words.length + 1)), 0, pick(SAID));
    const plain = words.join(' ');
    const open: string[] = [];
    const rich = Array.from(plain, (sign) => {
      const code = sign.codePointAt(0)!;
      const said = random() < 0.04 ? pick([`&#${code};`, `&#x${code.toString(16)};`]) : sign;
      if (random() > 0.09) return said;
      if (random() < 0.15) return `<!-- x -->${said}`;
      if (open.length > 0 && random() < 0.6) return `</${open.pop()}>${said}`;
      open.push(pick(TAGS));
      return `<${open.at(-1)}>${said}`;
    });
    return {
      plain,
      rich:
        rich.join('') +
        open
          .reverse()
          .map((tag) => `</${tag}>`)
          .join(''),
    };
  };
  const shown = (text: string): string =>
    text
      .replace(/<!--.*?-->|<[^>]*>/g, '')
      .replace(/&#x([\da-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
      .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)));

  it.each([1, 2, 3])('is replaced with them too: sequence %i', (seed) => {
    const random = sequence(seed);
    const left: string[] = [];
    for (let n = 0; n < 1_500; n++) {
      const { plain, rich } = written(random);
      const was = bothOf(plain);
      for (const [at, said] of bothOf(rich).entries()) {
        if (REAL.test(shown(said)) && !REAL.test(was[at])) left.push(`${rich} -> ${said}`);
      }
    }
    expect(left).toEqual([]);
  });
});

describe('the time a rich text takes', () => {
  it.each([
    ['numbers its tags cut', '<b>12</b> 5<i>00</i> 07 1<b>1 22</b> 33 44, '],
    ['words a tag alone parts', '<b>Contact</b><i>Lind</i>qvist<b>zed@acme.example</b> '],
    ['tags with nothing between them', '<b></b><i></i><u></u>Ref '],
    ['links its tags cut', '<b>https://x.example/in/ast</b>rid-lindqvist '],
  ])('goes with its length, on one line: %s', (_, line) => {
    const timeOf = (length: number): number => {
      const text = line.repeat(Math.ceil(length / line.length));
      const worked = cpuTimer();
      redactText(text, OPTIONS);
      return worked();
    };
    timeOf(20_000);
    expect(timeOf(400_000)).toBeLessThan(15_000);
  });
});
