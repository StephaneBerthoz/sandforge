import { describe, expect, it } from 'vitest';
import { partsOfAMessage, quotedLettersRead } from './mimeBodies.js';
import { changed, shifted } from './textReading.js';

/** What each part of a text reads. */
const readIn = (text: string): string[] =>
  partsOfAMessage(text).map(({ written, reading, isAFile }) =>
    isAFile ? '(file)' : (reading?.text ?? written),
  );

/** A text with a word replaced in the first part that reads it. */
function replaced(text: string, word: string, by: string): string {
  for (const { start, written, reading } of partsOfAMessage(text)) {
    const at = (reading?.text ?? written).indexOf(word);
    if (at === -1) continue;
    const change = [{ start: at, end: at + word.length, replacement: by }];
    const all = shifted(reading?.back(change) ?? change, start);
    return changed(
      text,
      all.sort((a, b) => a.start - b.start),
    );
  }
  return text;
}

const lines = (text: string, of = 76, newline = '\r\n'): string =>
  text.replace(new RegExp(`.{${of}}(?=.)`, 'g'), `$&${newline}`);
const base64 = (text: string, charset: BufferEncoding = 'utf8'): string =>
  Buffer.from(text, charset).toString('base64');

const LETTER =
  'Bonjour Zélie Quorvath,\nvotre dossier est traité. Merci de votre patience, et à bientôt.\n';

describe('partsOfAMessage, a base64 body', () => {
  const headers =
    'From: a@b.example\r\nContent-Type: text/plain; charset="utf-8"\r\n' +
    'Content-Transfer-Encoding: base64\r\n\r\n';
  const message = `${headers}${lines(base64(LETTER))}\r\n\r\n--part--\r\nthe end`;

  it('reads it as the text it is, between the headers and what follows', () => {
    expect(readIn(message)).toEqual([headers, LETTER, '\r\n\r\n--part--\r\nthe end']);
  });

  it('encodes it again in lines of the same length where a name is replaced', () => {
    expect(replaced(message, 'Quorvath', 'Hale')).toBe(
      message.replace(lines(base64(LETTER)), lines(base64(LETTER.replace('Quorvath', 'Hale')))),
    );
  });

  it('writes a letter its charset lacks in UTF-8, and says so in the header', () => {
    const latin = message
      .replace('utf-8', 'iso-8859-1')
      .replace(lines(base64(LETTER)), lines(base64(LETTER, 'latin1')));
    expect(readIn(latin)[1]).toBe(LETTER);
    expect(replaced(latin, 'Quorvath', 'Łucja')).toBe(
      message.replace(lines(base64(LETTER)), lines(base64(LETTER.replace('Quorvath', 'Łucja')))),
    );
  });

  it('reads one its field cut, within a character too', () => {
    const cut = `${headers}${base64('Quorvath: été').slice(0, -1)}`;
    expect(readIn(cut)[1]).toBe('Quorvath: ét');
  });

  it('leaves a file, and base64 no header announces', () => {
    const pdf = Buffer.from([0x25, 0x50, 0x44, 0x46, 0, 1, 2, 0xff]).toString('base64');
    const file = `Content-Type: application/pdf\nContent-Transfer-Encoding: base64\n\n${pdf}\n`;
    expect(readIn(file)[1]).toBe('(file)');
    expect(readIn(`token: ${base64(LETTER)}`)).toEqual([`token: ${base64(LETTER)}`]);
  });

  it.each([
    ['', 'Quorvath'],
    ['', 'Quorvath\nZelmirande a rappelé'],
    ['', 'BONJOUR\r\nQUORVATH\r\n'],
    ['', 'Dossier45\nQuorvath\n'],
    ['', 'Ref/2026'],
    ['Content-Type: text/plain; charset=iso-8859-1\n', 'Quorvath'],
    ['Content-Type: text/plain\n', 'Bonjour\nQuorvath\n'],
    ['Content-Type: image/png\n', 'quorvath'],
  ])('reads as it is written a body pasted once decoded: %j %j', (type, body) => {
    const text = `From: x\n${type}Content-Transfer-Encoding: base64\n\n${body}`;
    expect(readIn(text).join('')).toBe(text);
  });

  it('takes the words after a file for none of its own', () => {
    const file = lines(Buffer.from(Array.from({ length: 200 }, (_, at) => at)).toString('base64'));
    const headers = 'Content-Type: image/png\nContent-Transfer-Encoding: base64\n\n';
    expect(readIn(`${headers}${file}\nQuorvath\n`)).toEqual([headers, '(file)', '\nQuorvath\n']);
  });

  it('reads a text of a few letters all the same', () => {
    const headers = 'Content-Transfer-Encoding: base64\n\n';
    expect(readIn(`${headers}${base64('Astrid')}`)[1]).toBe('Astrid');
    expect(readIn(`${headers}${base64('Zoé')}\n`)[1]).toBe('Zoé');
  });

  it('leaves a text in a charset nothing reads', () => {
    expect(readIn(message.replace('utf-8', 'x-unknown'))[1]).toBe('(file)');
  });
});

describe('partsOfAMessage, a quoted-printable body', () => {
  const headers =
    'Content-Type: text/html; charset=utf-8\nContent-Transfer-Encoding: quoted-printable\n\n';
  const body = '<p class=3D"x">Bonjour Z=C3=A9lie Quor=\nvath, =c3=a9t=C3=A9 =3D 1</p>\n';
  const message = `--part\n${headers}${body}\n--part--\n`;

  it('reads its letters and its cut lines, up to the next part', () => {
    expect(readIn(message)).toEqual([
      `--part\n${headers}`,
      '<p class="x">Bonjour Zélie Quorvath, été = 1</p>\n',
      '\n--part--\n',
    ]);
  });

  it('writes a change so encoded, and keeps every byte around it', () => {
    expect(replaced(message, 'Zélie Quorvath', 'Chloé = Hale')).toBe(
      message.replace('Z=C3=A9lie Quor=\nvath', 'Chlo=C3=A9 =3D Hale'),
    );
  });

  it('reads bytes that are no text of the charset it names as a mail program does', () => {
    expect(readIn(`${headers}Z=E9lie`)[1]).toBe('Zélie');
  });

  it('takes no word of a sentence for a header', () => {
    const text = 'The content-transfer-encoding: base64 header was missing.\n\nQuorvath';
    expect(readIn(text)).toEqual([text]);
  });
});

describe('quotedLettersRead', () => {
  it.each([
    ['Bonjour Z=C3=A9lie', 'Bonjour Zélie'],
    ['Bonjour Z=E9lie', 'Bonjour Zélie'],
    ['zq=40acme.example', 'zq@acme.example'],
  ])('reads %s with no header to say it', (written, read) => {
    expect(quotedLettersRead(written)?.text).toBe(read);
  });

  it.each([
    'name=Dean',
    'a=1&b=20',
    'x=C3',
    'color=FFAA00',
    'https://maps.example/?zoom=40maps.example.com',
    'n = 40 rows',
  ])('reads %s as it is', (written) => {
    expect(quotedLettersRead(written)).toBeUndefined();
  });
});
