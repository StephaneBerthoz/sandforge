import { describe, expect, it } from 'vitest';
import { asItReads, readingsOf, wordsJoined } from './textAsRead.js';

const base64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');

describe('asItReads', () => {
  it.each([
    ['a link that escapes it', 'https://x.example/?email=zq%40acme.example'],
    ['an entity', '<p>zq&#64;acme.example</p>'],
    ['an encoded word', `From: =?UTF-8?B?${base64('zq@acme.example')}?=`],
    [
      'the body of a message',
      `Content-Type: text/plain\nContent-Transfer-Encoding: base64\n\n${base64('Écrire à zq@acme.example demain')}\n`,
    ],
    ['a word cut in two', 'zq@ac\u00adme.example'],
    ['a sign spelled', 'zq (at) acme [dot] example'],
  ])('says the address a text writes by %s', (_by, text) => {
    expect(text).not.toContain('zq@acme.example');
    expect(asItReads(text)).toContain('zq@acme.example');
  });

  it.each([
    'Rappeler demain, 3 @ 5 EUR',
    'Jean-Pierre\n- oui\n- non',
    'https://shop.example/parcel/42?of=8',
    '',
  ])('is the text itself where it writes nothing otherwise: %j', (text) => {
    expect(asItReads(text)).toBe(text);
  });

  it('makes one number of no two readings', () => {
    expect(asItReads('12&nbsp;345')).toBe('12&nbsp;345 | 12 345');
  });
});

describe('readingsOf', () => {
  it('reads a rich text by its lines, as redact does', () => {
    const lines = readingsOf('Mme <b>Quor&shy;vath</b><br>Z&eacute;lie').map((reading) =>
      reading.split('\n').filter((line) => !/^\|*$/.test(line)),
    );
    expect(lines).toEqual([
      ['Mme Quor\u00advath', 'Zélie'],
      ['Mme Quorvath', 'Zélie'],
    ]);
  });

  it('gives an address the word "at" alone writes where it is one held', () => {
    const text = 'zq at acme.example';
    expect(readingsOf(text)).toEqual([text]);
    expect(readingsOf(text, new Set(['zq@acme.example']))).toEqual([text, 'zq@acme.example']);
  });

  it('leaves a file a message carries', () => {
    const picture = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1]),
      Buffer.from('zq@acme.example'),
    ]);
    const text = `Content-Type: image/png\nContent-Transfer-Encoding: base64\n\n${picture.toString('base64')}\n`;
    expect(readingsOf(text).join()).not.toContain('zq@acme.example');
  });
});

describe('wordsJoined', () => {
  it('gives the words of each link and of what an underscore joins', () => {
    expect(
      wordsJoined('Voir https://x.example/in/zelie-quorvath et cv_zelie_quorvath, demain'),
    ).toEqual(['https: x example in zelie quorvath', 'cv zelie quorvath']);
    expect(wordsJoined('https://x.example/?to=zelie.quorvath@acme.example&n=2')).toEqual([
      `https: x example ${'|'.repeat(27)} 2 | to | n`,
    ]);
  });
});
