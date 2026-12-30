import { describe, expect, it } from 'vitest';
import { encodedWordsRead } from './encodedWords.js';
import { changed } from './textReading.js';

const base64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');

/** A text with a word of what it reads replaced where it is written. */
function replaced(text: string, word: string, by: string): string {
  const reading = encodedWordsRead(text, '[?]');
  if (!reading) return text;
  const start = reading.text.indexOf(word);
  const changes = start === -1 ? [] : [{ start, end: start + word.length, replacement: by }];
  return changed(text, reading.back(changes));
}

describe('encodedWordsRead, what it reads', () => {
  it.each([
    [`=?UTF-8?B?${base64('Zélie Quorvath')}?=`, 'Zélie Quorvath'],
    ['=?utf-8?Q?Z=C3=A9lie_Quorvath?=', 'Zélie Quorvath'],
    ['=?ISO-8859-1?q?Z=E9lie?=', 'Zélie'],
    ['=?iso-8859-15?Q?C=BDur?=', 'Cœur'],
    ['=?windows-1252?Q?l=92=E9t=E9?=', 'l\u2019été'],
    // The language RFC 2231 lets a word say.
    ['=?utf-8*fr?Q?Z=C3=A9lie?=', 'Zélie'],
    // A letter sent as it is, against the standard, by some programs.
    ['=?utf-8?Q?Zélie?=', 'Zélie'],
  ])('reads %s', (written, read) => {
    expect(encodedWordsRead(`From: ${written} <z@y>`, '')?.text).toBe(`From: ${read} <z@y>`);
  });

  it('joins two side by side, a folded line between them, and keeps what else stands between', () => {
    expect(encodedWordsRead('=?utf-8?Q?Quor?=\r\n =?utf-8?Q?vath?= !', '')?.text).toBe(
      'Quorvath !',
    );
    expect(encodedWordsRead('=?utf-8?Q?Ana?= et =?utf-8?Q?Lea?=', '')?.text).toBe('Ana et Lea');
  });

  it('reads a character cut between two of them', () => {
    expect(encodedWordsRead('=?utf-8?Q?Z=C3?= =?utf-8?Q?=A9lie?=', '')?.text).toBe('Zélie');
  });

  it('is none for a text that holds none', () => {
    expect(encodedWordsRead('a =? b', '')).toBeUndefined();
    expect(encodedWordsRead('x=1?y=2', '')).toBeUndefined();
  });
});

describe('encodedWordsRead, what it writes', () => {
  it('writes a change in the word, the rest of it to the byte', () => {
    expect(
      replaced('=?utf-8?Q?R=c3=a9union:_Quorvath_(=C3=A9t=C3=A9)?= x', 'Quorvath', 'Hale'),
    ).toBe('=?utf-8?Q?R=c3=a9union:_Hale_(=C3=A9t=C3=A9)?= x');
  });

  it('encodes again in the same charset and the same way', () => {
    expect(replaced(`=?UTF-8?B?${base64('Zélie Quorvath')}?=`, 'Quorvath', 'Hale')).toBe(
      `=?UTF-8?B?${base64('Zélie Hale')}?=`,
    );
    expect(replaced('=?iso-8859-1?Q?Z=E9lie?=', 'Zélie', 'Chloé')).toBe('=?iso-8859-1?Q?Chlo=E9?=');
  });

  it('writes in UTF-8 a letter the charset has no way to write', () => {
    expect(replaced('=?iso-8859-1?Q?Z=E9lie?=', 'Zélie', 'Łucja')).toBe('=?UTF-8?Q?=C5=81ucja?=');
  });

  it('leaves the words nothing is changed in as they are, those beside it among them', () => {
    const [first, last] = ['=?utf-8?Q?Rappel=20?=', `=?utf-8?B?${base64('Quorvath')}?=`];
    expect(replaced(`${first} ${last}`, 'Quorvath', 'Hale')).toBe(
      `${first} =?utf-8?B?${base64('Hale')}?=`,
    );
  });

  it('writes a name two words share in words of no more than 75 characters', () => {
    const long = 'Compte rendu de la réunion avec Quor';
    const text = `=?utf-8?B?${base64(long)}?=\r\n =?utf-8?B?${base64('vath et ses équipes')}?=`;
    const written = replaced(text, 'Quorvath', 'Ashfield');
    expect(encodedWordsRead(written, '')?.text).toBe(
      'Compte rendu de la réunion avec Ashfield et ses équipes',
    );
    for (const word of written.split(/\s+/)) expect(word.length).toBeLessThanOrEqual(75);
  });

  it.each([
    ['=?x-unknown?Q?Z=E9lie?=', 'a charset nothing reads'],
    ['=?utf-8?B?%%%?=', 'no base64'],
    ['=?utf-8?Q?Z=E9lie?=', 'bytes that are no UTF-8'],
    ['=?utf-8?B?WsOpbGll', 'one cut before its end'],
  ])('writes a neutral word over %s, %s', (word) => {
    const text = `From: ${word} <z@y>`;
    expect(replaced(text, 'nobody', '')).toBe('From: [?] <z@y>');
  });
});
