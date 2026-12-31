/**
 * First names a text is read for alone, by the first word of each, and whom a
 * text has named so far. A rich text is read one part after another between
 * its tags: what a word or a part costs does not grow with the people held.
 *
 * Held for the time of a text, and never written, said nor logged.
 */

import {
  lookedUp,
  type LastName,
  type LastNamesLooked,
  type LastNamesSoFar,
} from './lastNamesOfTheRun.js';
import type { NamedInText } from './textRedaction.js';

/** First names by the first word of each, in the order they were given. */
export type ByFirstWord = ReadonlyMap<string, readonly NamedInText[]>;

function put(names: Map<string, NamedInText[]>, one: NamedInText): void {
  const same = names.get(one.words[0]);
  if (same) same.push(one);
  else names.set(one.words[0], [one]);
}

/** First names by the first word of each. */
export function byFirstWord(names: Iterable<NamedInText>): ByFirstWord {
  const by = new Map<string, NamedInText[]>();
  for (const one of names) put(by, one);
  return by;
}

/** Whether one of them is the words of a name. */
function holds(names: ByFirstWord, words: readonly string[]): boolean {
  const whole = words.join(' ');
  return names.get(words[0])?.some((one) => one.words.join(' ') === whole) ?? false;
}

/** Whom a text named, told from the others: a first name is no last name, though of the same words. */
const whomOf = ({ words, last }: NamedInText): string => `${last ? '|' : ''}${words.join(' ')}`;

const NO_ONE: ByFirstWord = new Map();
const NO_LAST: LastNamesLooked = new Map();

/** Whom a text has named so far, as the rest of it is read for them. */
export class NamedSoFar {
  // Of most texts, no one: nothing is made for them.
  private known?: Set<string>;
  private firstsOfTheirs?: Map<string, NamedInText[]>;
  private firstsOfOthers?: Map<string, NamedInText[]>;
  private looked?: LastNamesSoFar;
  private taken = 0;

  /**
   * @param named - Whom the text named already; who it names next is put among them.
   * @param called - The first names of the people the text's record is about:
   *   of another, a first name before another last name is not theirs.
   */
  constructor(
    private readonly named: NamedInText[],
    private readonly called: ByFirstWord,
  ) {
    this.takeNew();
  }

  /** Whether the text named no one yet. */
  get isEmpty(): boolean {
    return this.known === undefined;
  }

  /** The first names it named of the people its record is about, those of others, and the last names. */
  get theirs(): ByFirstWord {
    return this.firstsOfTheirs ?? NO_ONE;
  }
  get others(): ByFirstWord {
    return this.firstsOfOthers ?? NO_ONE;
  }
  get lasts(): LastNamesLooked {
    return this.looked ?? NO_LAST;
  }

  /** Note that the text names someone. */
  add(whom: NamedInText): void {
    if (this.known?.has(whomOf(whom))) return;
    this.named.push(whom);
    this.takeNew();
  }

  /** Take those its caller put among them since. */
  private takeNew(): void {
    const lasts: LastName[] = [];
    for (; this.taken < this.named.length; this.taken++) {
      const one = this.named[this.taken];
      const key = whomOf(one);
      if (this.known?.has(key)) continue;
      (this.known ??= new Set()).add(key);
      if (one.last) lasts.push({ last: one.words.join(' '), written: one.written });
      else if (holds(this.called, one.words)) put((this.firstsOfTheirs ??= new Map()), one);
      else put((this.firstsOfOthers ??= new Map()), one);
    }
    if (lasts.length > 0) lookedUp(lasts, (this.looked ??= new Map()));
  }
}
