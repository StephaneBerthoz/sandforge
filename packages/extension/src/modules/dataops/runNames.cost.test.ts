/**
 * What the names of a run cost a rich text, read one part after another
 * between its tags: whoever wrote in about its record is worked out once for
 * the text, and not once for each of its parts.
 */
import { describe, expect, it } from 'vitest';
import { cpuTimer } from '../../test/cpuTime.js';
import { RunNames } from './runNames.js';
import { redactText } from './textRedaction.js';

const CASE = '500000000000001AAA';
const digest = (): string => 'a'.repeat(64);

/** A name of letters alone, another for each number. */
const letters = (at: number): string =>
  [676, 26, 1].map((place) => String.fromCharCode(97 + (Math.floor(at / place) % 26))).join('');
const named = (at: number): string => `Q${letters(at)}a Z${letters(at)}orn`;

/** The names around a case that as many people wrote in about. */
function wroteIn(senders: number): ReturnType<RunNames['around']> {
  const names = new RunNames();
  for (let at = 0; at < senders; at++) {
    names.addSender([CASE], named(at), () => 'Grace Ashfield', `${letters(at)}@mail.example`);
  }
  return names.around({ Id: CASE });
}

/** Milliseconds of the processor a text takes, read once before for the machine to be warm. */
function costOf(text: string, senders: number): number {
  const names = wroteIn(senders);
  redactText('<p>Bonjour</p>', { names, digest });
  const worked = cpuTimer();
  redactText(text, { names, digest });
  return worked();
}

describe('RunNames, on a rich text with many tags and several senders', () => {
  it('works out once who wrote in, whatever the tags', () => {
    const text = '<p>Bonjour, <b>colis</b> perdu.</p>'.repeat(1_500);
    // Worked out again for each part, the second took thirty seconds.
    expect(costOf(text, 60)).toBeLessThan(1_500);
    expect(costOf(text, 2_000)).toBeLessThan(1_500);
  });

  it('costs no more a word where the text names them all', () => {
    const all = Array.from({ length: 1_000 }, (_, at) => `<li>${named(at)}</li>`).join('');
    const names = wroteIn(1_000);
    const worked = cpuTimer();
    const written = redactText(`<ul>${all}</ul>`, { names, digest });
    expect(worked()).toBeLessThan(3_000);
    expect(written).toBe(`<ul>${'<li>Grace Ashfield</li>'.repeat(1_000)}</ul>`);
  });
});
