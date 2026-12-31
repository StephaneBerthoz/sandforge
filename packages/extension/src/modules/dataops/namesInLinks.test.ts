import { describe, expect, it } from 'vitest';
import { joinedIn, pagesIn } from './namesInLinks.js';
import { RunNames } from './runNames.js';
import { namesReadIn, redactText } from './textRedaction.js';

const PEOPLE = [
  ['Astrid', 'Lindqvist', 'Nora', 'Keller'],
  ['Rémi', 'Lefèvre', 'Hugo', "O'Dell"],
  ['Mark', 'Stone', 'Ines', 'Marchetti'],
  ['Jean-Pierre', 'Vasseur', 'Hugo', 'Marchetti'],
  ['Jean-Élie', 'Le Vorlatin', 'Otto', 'Ashfield'],
];

const names = new RunNames();
PEOPLE.forEach(([first, last, madeFirst, madeLast], n) =>
  names.addPerson({ id: `00300000000000${n}AAA`, first, last }, () => ({
    first: madeFirst,
    last: madeLast,
  })),
);

/** The text with each name its links hold replaced, and how many it held. */
function read(text: string): { text: string; names: number } {
  const around = names.around({});
  return {
    text: redactText(text, { names: around, digest: () => '0'.repeat(64), encoded: true }),
    names: namesReadIn(text, around, true).length,
  };
}

describe('the names the links of a text hold', () => {
  it.each([
    ['https://people.example/astrid.lindqvist', 'https://people.example/Nora.Keller'],
    [
      'https://people.example/in/astrid-lindqvist-81a2/',
      'https://people.example/in/Nora-Keller-81a2/',
    ],
    ['www.people.example/?q=Astrid%20Lindqvist&p=2', 'www.people.example/?q=Nora%20Keller&p=2'],
    ['http://people.example/astrid_lindqvist#top', 'http://people.example/Nora_Keller#top'],
    [
      'https://people.example/find?who=Lindqvist+Astrid',
      'https://people.example/find?who=Keller+Nora',
    ],
  ])('are found whatever sign joins the two: %s', (link, written) => {
    const said = read(`Profile: ${link} seen today.`);
    expect(said.text).toBe(`Profile: ${written} seen today.`);
    expect(said.names).toBe(1);
  });

  it.each([
    [
      'https://forms.example/survey?firstName=Astrid&lastName=Lindqvist&lang=sv',
      'https://forms.example/survey?firstName=Nora&lastName=Keller&lang=sv',
    ],
    [
      'https://forms.example/?last_name=LINDQVIST&amp;first_name=ASTRID',
      'https://forms.example/?last_name=Keller&amp;first_name=Nora',
    ],
    [
      'https://files.example/astrid/lindqvist/contract.pdf',
      'https://files.example/Nora/Keller/contract.pdf',
    ],
    [
      'https://files.example/2026/lindqvist/astrid-81a2',
      'https://files.example/2026/Keller/Nora-81a2',
    ],
    [
      'https://forms.example/?f=R%C3%A9mi&l=Lef%C3%A8vre',
      'https://forms.example/?f=Hugo&l=O%27Dell',
    ],
  ])('are found half in a part of it and half in the next: %s', (link, written) => {
    const said = read(`Form: ${link} sent today.`);
    expect(said.text).toBe(`Form: ${written} sent today.`);
    expect(said.names).toBe(1);
  });

  it.each([
    [
      'https://people.example/?first=Astrid&city=Malmo&last=Lindqvist',
      'https://people.example/?first=Nora&city=Malmo&last=Keller',
    ],
    [
      'https://people.example/?name=Astrid&city=Malmo&surname=Lindqvist',
      'https://people.example/?name=Nora&city=Malmo&surname=Keller',
    ],
    [
      'https://people.example/?nome=Lindqvist&city=Malmo&primeiro_nome=Astrid',
      'https://people.example/?nome=Keller&city=Malmo&primeiro_nome=Nora',
    ],
    [
      'https://people.example/p?contact[lastName]=lindqvist&id=42&contact[firstName]=astrid#top',
      'https://people.example/p?contact[lastName]=Keller&id=42&contact[firstName]=Nora#top',
    ],
    [
      'https://people.example/?prenom=Astrid&ville=Lyon&cp=69001&nom=Lindqvist',
      'https://people.example/?prenom=Nora&ville=Lyon&cp=69001&nom=Keller',
    ],
    [
      'https://people.example/?first1=Lena&last1=Berg&first_name=Astrid&x=1&last_name=Lindqvist',
      'https://people.example/?first1=Lena&last1=Berg&first_name=Nora&x=1&last_name=Keller',
    ],
  ])(
    'are found each under the name of its answer, whatever stands between the two: %s',
    (link, written) => {
      expect(read(`Form: ${link} sent today.`)).toEqual({
        text: `Form: ${written} sent today.`,
        names: 1,
      });
    },
  );

  it.each([
    ['https://people.example/in/jean-elie-levorlatin', 'https://people.example/in/Otto-Ashfield'],
    ['https://people.example/in/jeanelie-le-vorlatin', 'https://people.example/in/Otto-Ashfield'],
    ['https://people.example/levorlatin/jeanelie', 'https://people.example/Ashfield/Otto'],
    ['CV_JeanElie_LeVorlatin.pdf', 'CV_Otto_Ashfield.pdf'],
    ['jean-elie.levorlatin', 'Otto.Ashfield'],
    ['jean-elie levorlatin', 'Otto Ashfield'],
  ])('are found where one of several words is written in one: %s', (written, made) => {
    expect(read(`Profile: ${written} seen today.`)).toEqual({
      text: `Profile: ${made} seen today.`,
      names: 1,
    });
  });

  it('are those of the one who has the name in one word, before one of several', () => {
    names.addPerson({ id: '003000000000021AAA', first: 'Paul', last: 'De Roy' }, () => ({
      first: 'Hugo',
      last: 'Ashfield',
    }));
    names.addPerson({ id: '003000000000022AAA', first: 'Paul', last: 'Deroy' }, () => ({
      first: 'Hugo',
      last: 'Keller',
    }));
    expect(read('https://people.example/in/paul-deroy').text).toBe(
      'https://people.example/in/Hugo-Keller',
    );
  });

  it('are read through their escapes, and written so that the link still holds together', () => {
    expect(read('See https://people.example/r%C3%A9mi-lef%C3%A8vre?x=1.')).toEqual({
      text: 'See https://people.example/Hugo-O%27Dell?x=1.',
      names: 1,
    });
  });

  it('are looked for with both names side by side, and never where the words say something else', () => {
    for (const text of [
      'https://people.example/astrid/2026',
      'https://people.example/lindqvist-bay/astrid',
      'www.lindqvist-plumbing.example',
      'https://parcels.example/please-mark-stone-as-delivered',
      'https://shop.example/mark/stone/42',
      'https://shop.example/?color=mark&kind=stone',
      'https://people.example/?city=Astrid&country=Malmo&last=Lindqvist',
      'https://people.example/?first=Astrid&city=Malmo&last=Berg',
      'https://people.example/?name=Astrid&city=Malmo&name=Lindqvist',
      'https://shop.example/?first=mark&city=malmo&last=stone',
      'https://people.example/astrid/lindqvistsson/',
      'https://people.example/%E9%zz-100%',
      '',
    ]) {
      expect(read(text)).toEqual({ text, names: 0 });
    }
  });

  it.each([
    ['CV_Astrid_Lindqvist.pdf', 'CV_Nora_Keller.pdf'],
    ['CV_2026_Astrid_Lindqvist.pdf', 'CV_2026_Nora_Keller.pdf'],
    ['Lindqvist_Astrid_V2', 'Keller_Nora_V2'],
    ['Astrid_Lindqvist_2026-12-01_signed', 'Nora_Keller_2026-12-01_signed'],
    ['Contrat-2026_Jean-Pierre_Vasseur.pdf', 'Contrat-2026_Hugo_Marchetti.pdf'],
    ['CV__Astrid_Lindqvist_.pdf', 'CV__Nora_Keller_.pdf'],
  ])('are found where an underscore joins them in the name of a file: %s', (file, written) => {
    expect(read(`See ${file} today.`)).toEqual({ text: `See ${written} today.`, names: 1 });
  });

  it('are none of a code an underscore joins', () => {
    for (const text of [
      'Lot ASTRID_2026_01, LINDQVIST_X7',
      'field please_mark_stone_as_delivered__c',
      'e-mail_template_2',
      'Astrid-2_Lindqvistsson',
    ]) {
      expect(read(text)).toEqual({ text, names: 0 });
    }
  });

  it('are left in a text read for its letters alone', () => {
    const text = 'https://people.example/astrid-lindqvist';
    const options = { names: names.around({}), digest: () => '0'.repeat(64) };
    expect(redactText(text, options)).toBe(text);
  });
});

describe('the pages a text names without their scheme', () => {
  const pages = (text: string): string[] => pagesIn(text).map(([from, to]) => text.slice(from, to));

  it.each([
    ['see linkedin.com/in/astrid-lindqvist.', ['linkedin.com/in/astrid-lindqvist']],
    ['(fr.linkedin.com:443/in/a?b=c)', ['fr.linkedin.com:443/in/a?b=c']],
    ['müller.example/kontakt, x.com/zq', ['müller.example/kontakt', 'x.com/zq']],
  ])('are read up to the end of the sentence: %s', (text, expected) => {
    expect(pages(text)).toEqual(expected);
  });

  it.each([
    'https://social.example/in/astrid',
    'www.social.example/in/astrid',
    'zq@acme.example/x',
    'and/or, 1.5/2.5, S.A./N.V., 12.06/kg',
    '../src.old/file and C:\\\\tmp.old/x',
    'nothing here',
  ])('are no link, no address, no path and no number: %s', (text) => {
    expect(pages(text)).toEqual([]);
  });

  it('are given once with the links and the words an underscore joins', () => {
    const text = 'https://a.example/x_y b.example/z_t u_v';
    expect(joinedIn(text).map(([from, to]) => text.slice(from, to))).toEqual([
      'https://a.example/x_y',
      'b.example/z_t',
      'u_v',
    ]);
  });
});
