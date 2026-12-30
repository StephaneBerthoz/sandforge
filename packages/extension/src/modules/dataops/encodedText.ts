/**
 * What a text says in another form than its letters: the encoded words of an
 * email's headers (`encodedWords.ts`), what quoted-printable writes of a
 * letter (`mimeBodies.ts`). Every engine that takes the personal data out of a
 * text reads it here, and so does what verifies one: read otherwise by one of
 * them, a real address went through.
 *
 * What is changed in a text is written in the form what it replaces had; the
 * rest keeps every byte.
 *
 * Pure: a text in, what it reads out.
 */

import { encodedWordsRead } from './encodedWords.js';
import { quotedLettersRead } from './mimeBodies.js';
import { readThrough, type Reading } from './textReading.js';

/** What replaces an encoded word that cannot be read: it says that something stood there, and nothing of it. */
export const UNREADABLE_WORD = '[REDACTED]';

const READINGS: ReadonlyArray<(text: string) => Reading | undefined> = [
  (text) => encodedWordsRead(text, UNREADABLE_WORD),
  quotedLettersRead,
];

/**
 * A text with what it writes in another form read; undefined where it writes
 * nothing so.
 */
export function encodedRead(written: string): Reading | undefined {
  return written.includes('=') ? readThrough(written, READINGS) : undefined;
}
