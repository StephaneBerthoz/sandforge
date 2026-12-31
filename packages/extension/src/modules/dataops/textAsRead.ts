/**
 * A text as someone reads it, for what looks for a name or an address in it
 * and writes nothing: the detection of the fields that hold someone's data,
 * and the verification of a masking. A run that anonymizes everything finds
 * them in every form a text writes them in; read as it is written alone, the
 * address a link escapes was in no field detected and in no text verified.
 *
 * Pure: a text in, what it reads out.
 */

import { disguisedAddressesIn } from './disguisedAddresses.js';
import { partsOfAMessage } from './mimeBodies.js';
import { underscoredIn, wordsJoinedIn } from './namesInLinks.js';
import { emailsIn } from './emailsInText.js';
import { linesReadIn } from './textRedaction.js';
import { linksOf } from './webAddresses.js';
import { joinedRead } from './wordsCut.js';

/**
 * The ways a text reads: each body of a message it keeps, by its lines, every
 * other form in it read as its letters; and the same without the cuts of its
 * words. A space within a link is a sign that does not end it, as redact
 * reads it.
 *
 * @param held - Addresses looked for where the word "at" writes their sign, in lower case.
 * @param isOfAName - Whether a word is one of a name the text is read for,
 *   where the caller knows them (`linesAsRead`).
 */
export function readingsOf(
  text: string,
  held?: ReadonlySet<string>,
  isOfAName?: (word: string) => boolean,
): string[] {
  const readings = new Set<string>();
  for (const { written, reading, isAFile } of partsOfAMessage(text)) {
    if (isAFile) continue;
    for (const lines of linesReadIn(reading?.text ?? written, true, isOfAName)) {
      readings.add(lines);
      const whole = joinedRead(lines)?.text;
      if (whole !== undefined) readings.add(whole);
    }
  }
  for (const lines of [...readings]) {
    for (const { address } of disguisedAddressesIn(lines, held)) readings.add(address);
  }
  return [...readings];
}

/** What parts two readings of a text in one: no number and no name goes on over it. */
const PARTED = ' | ';

/** The same in one text; the text itself where it reads as it is written. */
export function asItReads(text: string): string {
  const readings = readingsOf(text).filter((reading) => reading !== text);
  return readings.length === 0 ? text : [text, ...readings].join(PARTED);
}

/**
 * The words of the links of a text and of what an underscore joins, each by
 * itself: "in lindqvist astrid". Those of an address are its own, looked for
 * as one.
 */
export function wordsJoined(text: string): string[] {
  const words: string[] = [];
  let read = '';
  for (const { start, end } of emailsIn(text)) {
    read += text.slice(read.length, start) + '|'.repeat(end - start);
  }
  read += text.slice(read.length);
  wordsJoinedIn(read, [...linksOf(read), ...underscoredIn(read)], (said) => {
    words.push(said.replaceAll('\n', ' '));
    return [];
  });
  return words;
}
