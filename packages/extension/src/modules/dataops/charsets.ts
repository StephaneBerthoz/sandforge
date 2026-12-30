/**
 * The charsets an email names for the bytes it writes its words in: read
 * character by character, each with the bytes it takes, and written again.
 *
 * UTF-8, US-ASCII, ISO-8859-1, ISO-8859-15 and Windows-1252 are read and
 * written; any other the platform decodes is read, and written where what is
 * written is ASCII. ISO-8859-1 is read as Windows-1252, which mail programs
 * send under its name.
 *
 * Pure: bytes and texts in, texts and bytes out.
 */

/** What Windows-1252 writes from 0x80 to 0x9F, where ISO-8859-1 has no letter. */
const FROM_80 =
  '\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f' +
  '\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178';

/** What ISO-8859-15 writes otherwise than ISO-8859-1. */
const LATIN_9: Readonly<Record<number, string>> = {
  0xa4: '\u20ac',
  0xa6: '\u0160',
  0xa8: '\u0161',
  0xb4: '\u017d',
  0xb8: '\u017e',
  0xbc: '\u0152',
  0xbd: '\u0153',
  0xbe: '\u0178',
};

/** The character of a byte in Windows-1252, as a page or an email that says none reads it. */
export const windows1252 = (byte: number): string =>
  byte >= 0x80 && byte < 0xa0 ? FROM_80[byte - 0x80] : String.fromCharCode(byte);

const latin9 = (byte: number): string => LATIN_9[byte] ?? String.fromCharCode(byte);

/** A character of a text and how many bytes write it. */
export interface CharacterRead {
  char: string;
  bytes: number;
}

/** A charset, by the bytes it writes a text in. */
export interface Charset {
  /** The text of bytes; undefined where they are none of it. */
  text(bytes: Uint8Array): string | undefined;
  /** Its characters, first to last; undefined too where what a byte says hangs on those before it, as in ISO-2022-JP. */
  characters(bytes: Uint8Array): CharacterRead[] | undefined;
  /** A text in its bytes; undefined for one it has no way to write. */
  write(text: string): Buffer | undefined;
}

/** One of a byte a character. */
function ofOneByte(charOf: (byte: number) => string, most = 0xff): Charset {
  let bytes: Map<string, number> | undefined;
  return {
    text: (read) => Array.from(read, charOf).join(''),
    characters: (read) => Array.from(read, (byte) => ({ char: charOf(byte), bytes: 1 })),
    write: (text) => {
      bytes ??= new Map(Array.from({ length: most + 1 }, (_, byte) => [charOf(byte), byte]));
      const written: number[] = [];
      for (const char of text.normalize('NFC')) {
        const byte = bytes.get(char);
        if (byte === undefined) return undefined;
        written.push(byte);
      }
      return Buffer.from(written);
    },
  };
}

/** The most bytes a charset writes one character in. */
const CHARACTER_BYTES = 4;

/** A text ASCII writes. */
// oxlint-disable-next-line no-control-regex
const IN_ASCII = /^[\u0000-\u007f]*$/;

/** One the platform decodes, its characters told apart by the bytes that make one. */
function ofThePlatform(label: string): Charset | undefined {
  let decoder: InstanceType<typeof TextDecoder>;
  try {
    decoder = new TextDecoder(label, { fatal: true, ignoreBOM: true });
  } catch {
    return undefined;
  }
  const decoded = (bytes: Uint8Array): string | undefined => {
    try {
      return decoder.decode(bytes);
    } catch {
      return undefined;
    }
  };
  return {
    text: decoded,
    characters: (bytes) => {
      const read: CharacterRead[] = [];
      for (let at = 0; at < bytes.length;) {
        let taken = 0;
        for (let count = 1; count <= CHARACTER_BYTES && at + count <= bytes.length; count++) {
          const char = decoded(bytes.subarray(at, at + count));
          if (char === undefined || char === '') continue;
          read.push({ char, bytes: count });
          taken = count;
          break;
        }
        if (taken === 0) return undefined;
        at += taken;
      }
      return read;
    },
    // Every one of them writes the letters of English as ASCII does, but UTF-16.
    write: (text) =>
      IN_ASCII.test(text) && !label.startsWith('utf-16') ? Buffer.from(text, 'ascii') : undefined,
  };
}

const UTF_8: Charset = {
  text: () => undefined,
  characters: () => undefined,
  ...ofThePlatform('utf-8'),
  write: (text) => Buffer.from(text, 'utf8'),
};

/** Those written as well as read, by the names mail gives them. */
const KNOWN: Readonly<Record<string, Charset>> = {
  'utf-8': UTF_8,
  utf8: UTF_8,
  'us-ascii': ofOneByte(windows1252, 0x7f),
  ascii: ofOneByte(windows1252, 0x7f),
  'iso-8859-1': ofOneByte(windows1252),
  latin1: ofOneByte(windows1252),
  'windows-1252': ofOneByte(windows1252),
  cp1252: ofOneByte(windows1252),
  'iso-8859-15': ofOneByte(latin9),
  'latin-9': ofOneByte(latin9),
};

/** A charset by its name; undefined for one that is not read. */
export function charsetOf(name: string): Charset | undefined {
  const label = name.trim().toLowerCase();
  return Object.hasOwn(KNOWN, label) ? KNOWN[label] : ofThePlatform(label);
}
