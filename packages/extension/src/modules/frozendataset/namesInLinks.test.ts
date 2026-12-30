import { describe, expect, it } from 'vitest';
import { RunNames } from '../dataops/runNames.js';
import { namesInLinks } from './namesInLinks.js';

const PEOPLE = [
  ['Astrid', 'Lindqvist', 'Nora', 'Keller'],
  ['Rémi', 'Lefèvre', 'Hugo', "O'Dell"],
  ['Mark', 'Stone', 'Ines', 'Marchetti'],
];

const names = new RunNames();
PEOPLE.forEach(([first, last, madeFirst, madeLast], n) =>
  names.addPerson({ id: `00300000000000${n}AAA`, first, last }, () => ({
    first: madeFirst,
    last: madeLast,
  })),
);

/** The text with each name its links hold replaced, and those names as words. */
function read(text: string): { text: string; names: string[] } {
  const found = namesInLinks(text, (link) => names.foundIn(link));
  let written = text;
  for (const { start, end, replacement } of [...found].reverse()) {
    written = written.slice(0, start) + replacement + written.slice(end);
  }
  return { text: written, names: found.map(({ name }) => name) };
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
    expect(said.names).toHaveLength(1);
  });

  it('are read through their escapes, and written so that the link still holds together', () => {
    const { text, names: found } = read('See https://people.example/r%C3%A9mi-lef%C3%A8vre?x=1.');
    expect(found).toEqual(['rémi lefèvre']);
    expect(text).toBe('See https://people.example/Hugo-O%27Dell?x=1.');
  });

  it('are looked for in the links alone, both names side by side, and never where the words say something else', () => {
    for (const text of [
      'Astrid Lindqvist called.',
      'https://people.example/astrid/2026',
      'https://people.example/lindqvist-bay/astrid',
      'https://parcels.example/please-mark-stone-as-delivered',
      'https://people.example/%E9%zz-100%',
      '',
    ]) {
      expect(read(text)).toEqual({ text, names: [] });
    }
  });
});
