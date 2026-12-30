import { describe, expect, it } from 'vitest';

import { cpuTimer } from '../../test/cpuTime.js';
import { halfNamesIn, isLeft } from './halfNames.js';
import { RunNames } from './runNames.js';

/** The people of the run, and what it writes for each. */
const PEOPLE = [
  ['Isaure', 'Quillfeather', 'Xavier', 'Perrin'],
  ['Rose', 'Ferrancourt', 'Hugo', 'Marchand'],
  ['Pierre', 'de la Tour', 'Louis', 'Seguin'],
  ['Will', 'Garcia Lopez', 'Jules', 'Barbier'],
  // Someone whose first name is the one the run draws for Isaure Quillfeather.
  ['Xavier', 'Lindqvist', 'Noé', 'Guibert'],
] as const;

const names = new RunNames();
for (const [n, [first, last, drawnFirst, drawnLast]] of PEOPLE.entries()) {
  names.addPerson({ id: `00300000000000${n}AAA`, first, last }, () => ({
    first: drawnFirst,
    last: drawnLast,
  }));
}

const written = PEOPLE.map(([, , first, last]) => `${first} ${last}`);

/** The words of a full name a text held that are left in what it became. */
function left(before: string, after: string, drawn: readonly string[] = written): string[] {
  const around = names.around({ Id: '500000000000001AAA' });
  const halves = halfNamesIn(before, after, {
    namesIn: (lines, apart) => around.foundIn(lines, apart),
    everyForm: true,
    around,
  });
  const words = halves.filter((half) => isLeft(half, (name) => drawn.includes(name)));
  return [...new Set(words.map(({ word }) => word))];
}

describe('halfNamesIn', () => {
  it.each([
    [
      'a first name in front of a made-up last one',
      '<p>Bonjour Isaure Quillfeather,</p>',
      '<p>Bonjour Isaure Perrin,</p>',
      ['Isaure'],
    ],
    [
      'a last name behind a made-up first one',
      'Merci Isaure Quillfeather.',
      'Merci Xavier Quillfeather.',
      ['Quillfeather'],
    ],
    ['one alone', 'Bonjour Isaure Quillfeather,', 'Bonjour Isaure,', ['Isaure']],
    [
      'one beside [REDACTED]',
      'Bonjour Isaure Quillfeather,',
      'Bonjour Isaure [REDACTED],',
      ['Isaure'],
    ],
    [
      'one written in capitals, last name first',
      'QUILLFEATHER ISAURE, devis',
      'PERRIN ISAURE, devis',
      ['ISAURE'],
    ],
    [
      'the first name that is a word too',
      'Bonjour Rose Ferrancourt,',
      'Bonjour Rose Marchand,',
      ['Rose'],
    ],
    [
      'it beside the word the text says too',
      'Bonjour Rose Ferrancourt, une rose pâle',
      'Bonjour Rose Marchand, une rose pâle',
      ['Rose'],
    ],
    [
      'one word of a last name of several',
      'Bonjour Will Garcia Lopez,',
      'Bonjour Jules Barbier Lopez,',
      ['Lopez'],
    ],
    [
      'a name set in bold',
      '<p>Bonjour <b>Isaure</b> <b>Quillfeather</b>,</p>',
      '<p>Bonjour <b>Isaure</b> <b>Perrin</b>,</p>',
      ['Isaure'],
    ],
    [
      'a name a tag cuts',
      'Bonjour Isaure Quill<span>feather</span>,',
      'Bonjour Isaure Per<span>rin</span>,',
      ['Isaure'],
    ],
    [
      'a name written with an entity',
      'Bonjour Isaure&nbsp;Quillfeather,',
      'Bonjour Isaure&nbsp;Perrin,',
      ['Isaure'],
    ],
    [
      'one in a text cut to its field',
      'Bonjour Isaure Quillfeather,\nà demain\nsigné',
      'Bonjour Isaure Perrin,\nà dem',
      ['Isaure'],
    ],
    [
      'one of two said',
      'Isaure Quillfeather\nRose Ferrancourt',
      'Xavier Perrin\nRose Marchand',
      ['Rose'],
    ],
  ])('finds %s', (_, before, after, words) => {
    expect(left(before, after)).toEqual(words);
  });

  it.each([
    [
      'a name replaced whole',
      '<p>Bonjour Isaure Quillfeather,</p>',
      '<p>Bonjour Xavier Perrin,</p>',
    ],
    [
      'the word the text says besides the name',
      'Rose pâle pour Rose Ferrancourt',
      'Rose pâle pour Hugo Marchand',
    ],
    [
      'the word at the head of a sentence',
      'Pierre angulaire du projet. Merci Pierre de la Tour.',
      'Pierre angulaire du projet. Merci Louis Seguin.',
    ],
    [
      'the word right after the name',
      'Will Garcia Lopez. Will you call back?',
      'Jules Barbier. Will you call back?',
    ],
    [
      'the particle of a last name',
      'Pierre de la Tour, à côté de la gare',
      'Louis Seguin, à côté de la gare',
    ],
    [
      'the first name the run draws for someone, that of someone else it has',
      'Isaure Quillfeather avec Xavier Lindqvist',
      'Xavier Perrin avec Noé Guibert',
    ],
    ['a name written over two lines', 'Merci\nQuillfeather\nIsaure', 'Merci\nPerrin\nXavier'],
    [
      'one that a word follows, written over two lines',
      'Mme Garcia Lopez\nWill. will call back',
      'Mme Barbier\nJules. will call back',
    ],
    [
      'a text cut to its field',
      'Rose pâle\nBonjour Isaure Quillfeather,\nà demain\nsigné',
      'Rose pâle\nBonjour Xavier Perrin,\nà dem',
    ],
    ['a first name the text says alone, with no full name', 'Bonjour Isaure', 'Bonjour Isaure'],
    ['a text that names no one', 'Rose pâle, pierre bleue', 'Rose pâle, pierre bleue'],
    ['nothing left', 'Bonjour Isaure Quillfeather', ''],
  ])('leaves %s', (_, before, after) => {
    expect(left(before, after)).toEqual([]);
  });

  it('gives a first name the run may have drawn with the names it may be part of there', () => {
    const before = 'Xavier Lindqvist avec Isaure Quillfeather';
    const after = 'Noé Guibert avec Xavier Perrin';
    expect(left(before, after)).toEqual([]);
    // Drawn for no one: the first name of the source, in front of another last name.
    expect(left(before, 'Xavier Guibert avec Hugo Perrin', ['Hugo Perrin'])).toEqual(['Xavier']);
  });

  it('counts a word the text has beside a last name that may be written, where none is known', () => {
    const around = names.around({});
    const read = {
      namesIn: (lines: string, apart: ReadonlyArray<readonly [number, number]>) =>
        around.foundIn(lines, apart).map((name) => ({ ...name, replacement: '' })),
      everyForm: true,
    };
    const before = 'Rose pâle\npour Rose Ferrancourt';
    const after = 'pour Rose Etcheverry\nRose pâle';
    const flat = before.replaceAll('\n', ' ');
    const isLeftOf = (halves: ReturnType<typeof halfNamesIn>): boolean =>
      halves.some((half) => isLeft(half, () => false));
    expect(isLeftOf(halfNamesIn(flat, 'Rose pâle pour Rose Etcheverry', read))).toBe(true);
    expect(isLeftOf(halfNamesIn(flat, 'Rose pâle pour Hugo Etcheverry', read))).toBe(false);
    expect(
      isLeftOf(
        halfNamesIn(before, after, { ...read, mayBeWritten: (word) => word === 'etcheverry' }),
      ),
    ).toBe(true);
  });

  it.each([
    [
      'the path of a link',
      'https://acme.example/in/isaure-quillfeather',
      ['https://acme.example/in/isaure-Perrin', 'isaure'],
      ['https://acme.example/in/Xavier-quillfeather', 'quillfeather'],
    ],
    [
      'what a link asks for',
      'https://acme.example/in?name=Isaure%20Quillfeather',
      ['https://acme.example/in?name=Isaure%20Perrin', 'Isaure'],
      ['https://acme.example/in?name=Xavier%20Quillfeather', 'Quillfeather'],
    ],
    [
      'the link of a tag',
      '<a href="https://acme.example/in/isaure-quillfeather">vu</a>',
      ['<a href="https://acme.example/in/isaure-Perrin">vu</a>', 'isaure'],
      ['<a href="https://acme.example/in/Xavier-quillfeather">vu</a>', 'quillfeather'],
    ],
    [
      'the name of a file',
      'joint CV_Isaure_Quillfeather.pdf',
      ['joint CV_Isaure_Perrin.pdf', 'Isaure'],
      ['joint CV_Xavier_Quillfeather.pdf', 'Quillfeather'],
    ],
    [
      'a name without a space',
      'joint IsaureQuillfeather',
      ['joint IsaurePerrin', 'Isaure'],
      ['joint XavierQuillfeather', 'Quillfeather'],
    ],
    [
      'one in lower case',
      'dossier isaurequillfeather',
      ['dossier isaureperrin', 'isaure'],
      ['dossier xavierquillfeather', 'quillfeather'],
    ],
  ])('finds each half in %s', (_, before, ...halves) => {
    for (const [after, word] of halves) expect(left(before, after), after).toEqual([word]);
  });

  it.each([
    ['https://acme.example/in/isaure-quillfeather', 'https://acme.example/in/xavier-perrin'],
    ['joint CV_Isaure_Quillfeather.pdf', 'joint CV_Xavier_Perrin.pdf'],
    ['joint IsaureQuillfeather', 'joint XavierPerrin'],
    ['login: iquillfeather', 'login: xperrin'],
    // Words a link, a file and a text have besides any name.
    ['https://acme.example/rose/will-power', 'https://acme.example/rose/will-power'],
    ['rapport_rose_2026.pdf pour RoseFerrancourt', 'rapport_rose_2026.pdf pour HugoMarchand'],
    ['WillPower et WillGarciaLopez', 'WillPower et JulesBarbier'],
    // The host of a link that names someone, and the "de" of a login.
    [
      'https://garcia.example/in/will-garcia-lopez, WillGarciaLopez',
      'https://garcia.example/in/jules-barbier, JulesBarbier',
    ],
    [
      'login: pdelatour, https://made.example/in/rose-ferrancourt',
      'login: lseguin, https://made.example/in/hugo-marchand',
    ],
    // What was written over the name of another, which one of them has too.
    [
      'Bonjour Isaure Quillfeather, /in/isaure-quillfeather, XavierLindqvist',
      'Bonjour Xavier Perrin, /in/xavier-perrin, NoéGuibert',
    ],
  ])(
    'leaves what a link, a file or a word without a space says after a run: %s',
    (before, after) => {
      expect(left(before, after)).toEqual([]);
    },
  );

  it('finds the last name a login was made of, once it stands alone', () => {
    expect(left('login: iquillfeather', 'login: xquillfeather')).toEqual(['quillfeather']);
  });

  it('finds each half of a Japanese name, which no space parts', () => {
    const people = new RunNames();
    people.addPerson({ id: '003000000000009AAA', first: '健', last: '佐藤' }, () => ({
      first: '翔',
      last: '高橋',
    }));
    const around = people.around({});
    const of = (after: string): string[] =>
      halfNamesIn('佐藤健様、お世話になります', after, {
        namesIn: (lines, apart) => around.foundIn(lines, apart),
        everyForm: true,
        around,
      })
        .filter((half) => isLeft(half, (name) => name.replace(' ', '') === '高橋翔'))
        .map(({ word }) => word);
    expect(of('佐藤翔様、お世話になります')).toEqual(['佐藤']);
    expect(of('高橋健様、お世話になります')).toEqual(['健']);
    expect(of('高橋翔様、お世話になります')).toEqual([]);
  });

  it.each([
    [
      'words beside a name, each another',
      (word: string) => [`Isaure Quillfeather ${word} `, `Xavier Perrin ${word} `],
    ],
    [
      'words within a name, each another',
      (word: string) => [`Isaure ${word} Quillfeather `, `Xavier ${word} Perrin `],
    ],
    [
      'a half beside each of them',
      (word: string) => [`Isaure Quillfeather ${word} `, `Isaure Perrin ${word} `],
    ],
    [
      'links',
      (word: string) => [
        `https://x.example/in/isaure-quillfeather/${word} `,
        `https://x.example/in/isaure-perrin/${word} `,
      ],
    ],
  ])('reads a text of one line in a time in proportion to its length: %s', (_, said) => {
    const wordOf = (at: number): string =>
      (at * 7919 + 1000).toString(26).replace(/\d/g, (digit) => 'qrstuvwxyz'[Number(digit)]!);
    const cost = (many: number): number => {
      const pairs = Array.from({ length: many }, (_, at) => said(wordOf(at)));
      const [before, after] = [0, 1].map((at) => pairs.map((pair) => pair[at]).join(''));
      const spent = cpuTimer();
      left(before!, after!);
      return spent();
    };
    cost(500);
    const small = cost(4_000);
    expect(cost(16_000)).toBeLessThan(Math.max(small, 50) * 12);
  });

  it('reads a text in a time in proportion to its length', () => {
    const line = '<p>Bonjour <b>Isaure</b> Quillfeather, une rose pâle pour Rose Ferrancourt</p>\n';
    const became = '<p>Bonjour <b>Xavier</b> Perrin, une rose pâle pour Hugo Marchand</p>\n';
    const cost = (lines: number): number => {
      const [before, after] = [line.repeat(lines), became.repeat(lines)];
      const spent = cpuTimer();
      expect(left(before, after)).toEqual([]);
      return spent();
    };
    cost(200);
    const small = cost(1500);
    expect(cost(6000)).toBeLessThan(Math.max(small, 50) * 12);
  });
});
