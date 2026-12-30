import { describe, expect, it } from 'vitest';
import { addressesIn, wordsOfLinks } from './webAddresses.js';

/** A text with the address a value holds written "X". */
function without(text: string, value: string): string {
  let written = '';
  let at = 0;
  for (const [start, end] of addressesIn(text, value)) {
    written += `${text.slice(at, start)}X`;
    at = end;
  }
  return written + text.slice(at);
}

describe('addressesIn', () => {
  const SITE = 'https://www.acme.example';

  it.each([
    ['See https://www.acme.example', 'See X'],
    ['http://acme.example/ (new)', 'X (new)'],
    ['WWW.ACME.EXAMPLE, then acme.example.', 'X, then X.'],
    ['Site:acme.example', 'Site:X'],
    ['(www.acme.example)', '(X)'],
    ['//www.acme.example?', 'X?'],
    ['acme.example - renewal', 'X - renewal'],
    ['"https://www.acme.example"', '"X"'],
  ])('finds the address whatever its protocol, www. and final slash: %s', (text, expected) => {
    expect(without(text, SITE)).toBe(expected);
    // As the field may write it as well.
    expect(without(text, 'acme.example')).toBe(expected);
    expect(without(text, ' http://www.Acme.example/ ')).toBe(expected);
  });

  it.each([
    'https://www.acme.example/shop',
    'acme.example/shop',
    'acme.example?ref=12',
    'acme.example:8080',
    'https://shop.acme.example',
    'www.acme.example.org',
    'my-acme.example',
    'acme.example-old',
    'info@acme.example',
    'https://go.example/?to=https://www.acme.example/',
    'https://archive.example/https://www.acme.example',
    'acme example',
    'https://www.lumiere.example',
  ])('leaves any other link: %s', (text) => {
    expect(without(text, SITE)).toBe(text);
  });

  it('finds the page of a profile, and none under it nor beside it', () => {
    const profile = 'https://www.linkedin.com/in/marie-dupont/';
    expect(without('linkedin.com/in/marie-dupont', profile)).toBe('X');
    for (const other of [
      'https://www.linkedin.com',
      'linkedin.com/in/marie-dupont-2',
      'linkedin.com/in/marie-dupont/details',
      'https://fr.linkedin.com/in/marie-dupont',
    ]) {
      expect(without(other, profile)).toBe(other);
    }
  });

  it('finds a page named by a question, and no other of its answers', () => {
    const page = 'https://forum.example/profile?id=12';
    expect(without('forum.example/profile?id=12', page)).toBe('X');
    expect(without('forum.example/profile?id=123', page)).toBe('forum.example/profile?id=123');
    expect(without('forum.example/profile?id=12&tab=2', page)).toBe(
      'forum.example/profile?id=12&tab=2',
    );
  });

  it.each([
    '',
    'none',
    'N/A',
    'marie',
    '@marie',
    'in/marie',
    '1.2',
    '12.05.1980',
    '732 829 320',
    'a b.example',
    'marie@acme.example',
  ])('looks for no value that is no web address: "%s"', (value) => {
    expect(addressesIn(`x ${value} y`, value)).toEqual([]);
  });
});

describe('wordsOfLinks', () => {
  it.each([
    [['https://social.example/in/lindqvist-astrid'], 'https social example in lindqvist astrid'],
    [
      ["www.müller_sohn.example/über?of=8&a=O'Brien"],
      "www müller sohn example über of 8 a O'Brien",
    ],
    [['https://a.example/J%C3%B6rg%20Hale'], 'https a example Jörg Hale'],
    [['https://a.example/%E0%A4%A/hale'], 'https a example E0 A4 A hale'],
    [['www.a.example', 'www.b.example/'], 'www a example | www b example'],
    [[], ''],
  ])('reads %j as words', (links, words) => {
    expect(wordsOfLinks(links)).toBe(words);
  });
});
