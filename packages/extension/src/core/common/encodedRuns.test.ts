import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { EncodedRuns } from './encodedRuns.js';
import { holdsRecordId, to18, withRecordIdsReplaced } from './salesforceId.js';

/** Bytes that look drawn at random, the same at each run of the test. */
function bytesOf(seed: string, size: number): Buffer {
  const blocks: Buffer[] = [];
  for (let n = 0; n * 32 < size; n++) {
    blocks.push(createHash('sha256').update(`${seed}|${n}`).digest());
  }
  return Buffer.concat(blocks).subarray(0, size);
}

const inLines = (text: string, width: number, end = '\r\n'): string =>
  (text.match(new RegExp(`.{1,${width}}`, 'g')) ?? []).join(end);

const TOKEN = '[RECORD ID]';
const CASE_ID = '5005g00000AbCdE';

/** How a piece of a text stands in it. */
function around(text: string, piece: string): 'said' | 'looks' | undefined {
  const start = text.indexOf(piece);
  return new EncodedRuns(text).around(start, start + piece.length);
}

describe('the bytes a text writes in base64', () => {
  it('leaves a picture of a rich text whole, whatever stands between two of its slashes', () => {
    const picture =
      '<img src="data:image/png;base64,iVBORw0KGgo/AAAANSUhEUgAAAAEAAA/bE5pWQq8WCmLqdW/Eo4p">';

    expect(withRecordIdsReplaced(picture, TOKEN)).toBe(picture);
    expect(holdsRecordId(picture)).toBe(false);
  });

  it('leaves three hundred pictures of 20 KB whole, in one line, in lines, or with their signs as entities', () => {
    for (let n = 0; n < 300; n++) {
      const picture = bytesOf(`picture ${n}`, 15_000).toString('base64');
      const written = [picture, inLines(picture, 76), picture.replaceAll('+', '&#43;')][n % 3];
      const text = `<p>See</p><img src="data:image/jpeg;base64,${written}"><p>Regards</p>`;

      expect(withRecordIdsReplaced(text, TOKEN)).toBe(text);
    }
  });

  it('leaves what no word before it says is encoded: an attachment, a certificate, a token, a hash', () => {
    for (let n = 0; n < 200; n++) {
      const bytes = bytesOf(`bytes ${n}`, 3_000);
      const texts = [
        `Content-Type: application/pdf\r\nContent-Transfer-Encoding: base64\r\n\r\n${inLines(bytes.toString('base64'), 76)}\r\n--b1--`,
        `-----BEGIN CERTIFICATE-----\n${inLines(bytes.toString('base64'), 64, '\n')}\n-----END CERTIFICATE-----`,
        `Bearer eyJhbGciOiJSUzI1NiJ9.${bytes.toString('base64url')}`,
        `https://files.example/get?sig=${encodeURIComponent(bytes.subarray(0, 256).toString('base64'))}`,
        `integrity="sha384-${bytes.subarray(0, 48).toString('base64')}"`,
        `Digest: ${bytes.subarray(0, 32).toString('base64')}`,
      ];
      for (const text of texts) expect(withRecordIdsReplaced(text, TOKEN)).toBe(text);
    }
  });

  it('still replaces the id of a link, beside a picture, beside a token, escaped, and in the link of a file', () => {
    const picture = bytesOf('beside', 3_000).toString('base64');
    const token = bytesOf('token', 60).toString('base64url');
    const id18 = to18(CASE_ID);
    const texts: Array<[string, string]> = [
      [
        `https://acme.example/lightning/r/Case/${CASE_ID}/view`,
        `https://acme.example/lightning/r/Case/${TOKEN}/view`,
      ],
      [
        `https://acme.example/lightning/r/Case/${id18}/view`,
        `https://acme.example/lightning/r/Case/${TOKEN}/view`,
      ],
      [`/${CASE_ID}/e?retURL=/001A000000aaaaA`, `/${TOKEN}/e?retURL=/${TOKEN}`],
      [`/${CASE_ID}/e?retURL=%2F${CASE_ID}`, `/${TOKEN}/e?retURL=%2F${TOKEN}`],
      [`?ids=${id18}%2C${id18}`, `?ids=${TOKEN}%2C${TOKEN}`],
      [
        `https://acme.example/file/${CASE_ID}/${token}`,
        `https://acme.example/file/${TOKEN}/${token}`,
      ],
      [`x?id&#61;${CASE_ID}&amp;f=1`, `x?id&#61;${TOKEN}&amp;f=1`],
      [
        `<img src="data:image/png;base64,${picture}"> on ${CASE_ID}, see ${id18}`,
        `<img src="data:image/png;base64,${picture}"> on ${TOKEN}, see ${TOKEN}`,
      ],
      [
        `${id18}\n${inLines(picture, 76, '\n')}\n\n${CASE_ID} is the case`,
        `${TOKEN}\n${inLines(picture, 76, '\n')}\n\n${TOKEN} is the case`,
      ],
    ];
    for (const [text, written] of texts) {
      expect(withRecordIdsReplaced(text, TOKEN)).toBe(written);
      expect(holdsRecordId(text)).toBe(true);
      expect(holdsRecordId(written)).toBe(false);
    }
  });

  it('takes for an id fifteen letters and digits in a path of words, whatever they are made of', () => {
    const text =
      'https://acme.example/lightning/r/Some/Long/Path/Of/Many/Words/a0XAbCdEf123456/view';

    expect(withRecordIdsReplaced(text, TOKEN)).toBe(text.replace('a0XAbCdEf123456', TOKEN));
  });

  it('tells what is said to be base64 from what looks like it, and from neither', () => {
    const bytes = bytesOf('told', 120).toString('base64');
    const piece = bytes.slice(40, 55);

    expect(around(`data:font/woff2;base64,${bytes}`, piece)).toBe('said');
    expect(around(`url(data%3Afont%2Fwoff2%3Bbase64%2C${bytes})`, piece)).toBe('said');
    expect(around(`Subject: =?utf-8?B?${bytes}?=`, piece)).toBe('said');
    expect(around(bytes, piece)).toBe('looks');
    expect(around('/lightning/articles/Knowledge/How-To-Reset', 'Knowledge')).toBeUndefined();
    expect(around('iPhone15Pro and a word', 'iPhone15Pro')).toBeUndefined();
  });

  it('reads a text of 131,072 characters in base64 once, not once for each of its pieces', () => {
    const text = inLines(bytesOf('long', 96_000).toString('base64'), 76).slice(0, 131_072);
    const before = process.cpuUsage();
    withRecordIdsReplaced(text, TOKEN);
    const { user, system } = process.cpuUsage(before);

    expect((user + system) / 1000).toBeLessThan(400);
  });
});
