import { describe, expect, it } from 'vitest';
import { RunNames } from './runNames.js';
import { namesReadIn, redactText } from './textRedaction.js';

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
      'https://people.example/%E9%zz-100%',
      '',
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
