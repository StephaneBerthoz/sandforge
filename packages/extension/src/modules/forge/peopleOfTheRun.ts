/**
 * The people a clone anonymized, looked for in the texts of its copies as the
 * run looked for them (`RunNames`): their first and last name in either order,
 * whatever the accents, whoever wrote in by a web form or an email in the
 * texts about that message alone unless the address they gave says the name is
 * theirs, the first or the last name alone of those a text's record points
 * at, the last name of anyone after a civility, "Mme Lindqvist", and two
 * words any sentence says, "luz roja", with a capital to each. What the run
 * leaves on purpose is no name left: a verification that looked for less
 * missed "DUPONT Marie", and one that looked for more counted the name of a
 * tool in a request to install it.
 *
 * A name the run looks for nowhere, "Customer Service", is found all the same
 * by its words in their order (`RunFullNames`), as is any name of a run in the
 * mode `standard`, which reads no text for the names of its other records.
 *
 * A link is another's words, which the run leaves as they are, and no name is
 * found in one: "www.martinez-plomberie.example", on the case of Ana Martinez.
 *
 * Two other things are read apart, for someone to look at: the names whoever
 * wrote in gave, in the texts the run leaves them in, a person's now and then
 * ({@link PeopleOfTheRun.sendersApartIn}); and the words that may be a name of
 * the run or a sentence's, which the run leaves too, "please mark stone", with
 * the names its links hold ({@link PeopleOfTheRun.doubtsIn}).
 *
 * Held for the time of a verification, never written, said nor logged.
 */

import {
  addressOfASender,
  isTypedByASender,
  recordsOfTheMessage,
} from '../dataops/everyPersonalField.js';
import { fullNameOf, nameKeyOf, RunFullNames } from '../dataops/runFullNames.js';
import {
  idKey,
  lastWordsOfAWhole,
  nameWordsOf,
  RunNames,
  wordsOfAFirstName,
  wordsOfALastName,
} from '../dataops/runNames.js';
import { asItsLinesRead, linksOf, type NameFound } from '../dataops/textRedaction.js';
import { wordsOfLinks } from '../dataops/webAddresses.js';

type Row = Readonly<Record<string, unknown>>;

/** Where no name is looked for in a text, start and end, in order. */
type Apart = (text: string) => Array<[number, number]>;

/** A text without what no name is looked for in. */
function withoutThem(text: string, apart: ReadonlyArray<readonly [number, number]>): string {
  let rest = '';
  let at = 0;
  for (const [start, end] of apart) {
    rest += `${text.slice(at, start)} | `;
    at = end;
  }
  return rest + text.slice(at);
}

/**
 * What the index writes for a name: its key after a sign no text has, in one
 * word, so that no name of a text, nor one of its two alone, reads as written
 * already.
 */
const MARK = '\u0001';
const BETWEEN = '\u0004';
const marked = (key: string): string => MARK + key.replaceAll(' ', BETWEEN);

/** The key of a first name found alone, by its folded words: no full name's (`nameKeyOf`). */
const aloneKey = (words: string): string => `\u0002${words}`;

/** The key a first name is found alone by; undefined for one no text is read for so. */
export function aloneKeyOf(first: unknown): string | undefined {
  const words = wordsOfAFirstName(first);
  return words && aloneKey(words.join(' '));
}

/** The sign the key of a last name found alone begins with, by its folded words. */
const LAST = '\u0003';

/** The key a last name is found alone by; undefined for one no text is read for so. */
export function lastKeyOf(last: unknown): string | undefined {
  const words = wordsOfALastName(last);
  return words && LAST + words;
}

/** The keys of the last names a name one field holds whole is found by: "Li Wei" is Mr Li as well as Mr Wei. */
export function lastKeysOfWhole(name: unknown): string[] {
  return lastWordsOfAWhole(name).map((words) => LAST + words);
}

/** Whether a key is that of a last name found alone. */
export const isALastKey = (key: string): boolean => key.startsWith(LAST);

/**
 * The keys of the names found in a text: a last name alone by the words that
 * stand there, "Lopez" of Ana Garcia Lopez. The first name beside it of
 * someone the run does not hold is no name of the run's.
 */
const keysOf = (found: readonly NameFound[], text: string): string[] =>
  found.flatMap(({ replacement, alone, last, beside, start, end }) => {
    if (alone !== undefined) return [aloneKey(alone)];
    if (last !== undefined) return [LAST + nameWordsOf(text.slice(start, end))];
    return !beside && replacement.startsWith(MARK)
      ? [replacement.slice(MARK.length).replaceAll(BETWEEN, ' ')]
      : [];
  });

/** The people of a run, each name by its key (`nameKeyOf`): see the module's comment. */
export class PeopleOfTheRun {
  private readonly index: RunNames;

  /** The names the index does not take. */
  private readonly inOrder = new RunFullNames();

  /** Of these, those whoever wrote in gave, by the message that holds each. */
  private readonly inTheirMessage = new Map<string, RunFullNames>();

  /** The names whoever wrote in gave, as the index takes one: for the texts about no message of theirs. */
  private readonly senders = new RunNames(Infinity);

  private readonly indexed = new Set<string>();
  private readonly keys = new Set<string>();

  /**
   * @param everything - Whether the run read its texts for the names of its other records.
   * @param most - The most people looked for as the run looks for them; those
   *   past it are looked for by their full name in its order alone.
   * @param apart - What no name is looked for in: the links of a text; its
   *   addresses too for a caller that looks for them as such.
   */
  constructor(
    private readonly everything: boolean,
    most = Infinity,
    private readonly apart: Apart = linksOf,
  ) {
    this.index = new RunNames(most);
  }

  /** How many names whoever wrote in gave are looked for in the texts about their message alone. */
  get sendersApart(): number {
    return this.index.sendersApart;
  }

  /** How many names it holds, a first name each among them. */
  get size(): number {
    return this.keys.size;
  }

  /** Whether one of them has the name of a key, a first or a last name's alone among them. */
  has(key: string): boolean {
    return this.keys.has(key);
  }

  /** Note the first and the last names of someone, by which they are found alone. */
  private called(...keys: ReadonlyArray<string | undefined>): void {
    for (const key of keys) if (key !== undefined) this.keys.add(key);
  }

  /** Take a name by its key, where the index does not take it. */
  private keep(key: string, index: (written: () => string) => void): void {
    this.keys.add(key);
    if (this.everything) {
      index(() => {
        this.indexed.add(key);
        return marked(key);
      });
    }
  }

  /**
   * Take a person of two names; their key, undefined for no full name. One
   * with a last name alone is looked for by it.
   */
  addPerson(id: string, first: unknown, last: unknown): string | undefined {
    this.called(aloneKeyOf(first), lastKeyOf(last));
    const key = fullNameOf(first, last);
    if (key === undefined) {
      if (this.everything) {
        this.index.addPerson({ id, first: null, last }, () => ({ first: null, last: null }));
      }
      return undefined;
    }
    this.keep(key, (written) =>
      this.index.addPerson({ id, first, last }, () => ({ first: written(), last: null })),
    );
    if (!this.indexed.has(key)) this.inOrder.add(key);
    return key;
  }

  /** The key of a name one field holds whole; of one word, "佐藤健", where the run reads its texts for it. */
  private keyOfWhole(name: unknown): string | undefined {
    const key = nameKeyOf(name);
    if (key !== undefined || !this.everything || lastKeysOfWhole(name).length === 0) return key;
    return String(name).trim();
  }

  /** Take a name one field holds whole. */
  addWhole(id: string, name: unknown): void {
    const key = this.keyOfWhole(name);
    if (key === undefined) return;
    this.called(aloneKeyOf(key.split(' ')[0]), ...lastKeysOfWhole(name));
    this.keep(key, (written) => this.index.addWhole(id, name, written));
    if (!this.indexed.has(key)) this.inOrder.add(key);
  }

  /**
   * Take the name a field of a source record holds whole: whoever wrote in,
   * by the address beside it, as the run took it.
   */
  addWholeOf(record: Row, field: string): void {
    const name = record[field];
    const id = String(record['Id'] ?? '');
    if (!this.everything || !isTypedByASender(field)) return this.addWhole(id, name);
    const key = this.keyOfWhole(name);
    if (key === undefined) return;
    const address = record[addressOfASender(field) ?? ''];
    this.keep(key, (written) =>
      this.index.addSender(recordsOfTheMessage(record), name, written, address),
    );
    this.senders.addWhole(id, name, () => marked(key));
    if (this.indexed.has(key)) return;
    // One the index does not take is replaced in its own record's texts, as its other values are.
    const own = this.inTheirMessage.get(idKey(id)) ?? new RunFullNames();
    own.add(key);
    this.inTheirMessage.set(idKey(id), own);
  }

  /**
   * The names a text holds, by their keys.
   *
   * @param record - The source record the text is of, with its lookups: whose
   *   messages it is about. None says it is about none.
   */
  foundIn(text: string, record: Row = {}): Set<string> {
    if (!this.everything) return this.inOrder.foundIn(text);
    const apart = this.apart(text);
    const rest = withoutThem(text, apart);
    const found = this.inOrder.foundIn(rest);
    const around = this.index.around(record);
    for (const key of keysOf(around.foundIn(text, apart), text)) found.add(key);
    // "Mme <b>Lindqvist</b>" is read by the words of its line, as the run reads it.
    const line = asItsLinesRead(text);
    if (line !== text) {
      for (const key of keysOf(around.foundIn(line, this.apart(line)), line)) found.add(key);
    }
    const own = this.inTheirMessage.get(idKey(String(record['Id'] ?? '')));
    for (const key of own?.foundIn(rest) ?? []) found.add(key);
    return found;
  }

  /**
   * The names a text may hold, by their keys, where the words say something
   * else as well and the run leaves them (`RunNames.doubtsIn`), and those its
   * links hold. None of a run that read no text for the names of its other
   * records: each full name is looked for there as it is written, whatever its
   * words say.
   *
   * @param record - As {@link foundIn} takes it.
   */
  doubtsIn(text: string, record: Row = {}): Set<string> {
    if (!this.everything) return new Set();
    const doubts = keysOf(this.index.doubtsIn(text, record, this.apart(text)), text);
    const links = linksOf(text).map(([start, end]) => text.slice(start, end));
    if (links.length === 0) return new Set(doubts);
    const words = wordsOfLinks(links);
    const inLinks = keysOf(this.index.around(record).foundIn(words, []), words);
    return new Set([...doubts, ...inLinks, ...this.inOrder.foundIn(words)]);
  }

  /**
   * The names whoever wrote in gave that a text holds where the run does not
   * look for them, by their keys: it is about no message of theirs, no address
   * they gave says the name is their own, and no record of the run has it. A
   * name the run looks for nowhere, "Customer Service", is no one's and is not
   * among them.
   *
   * @param record - As {@link foundIn} takes it.
   */
  sendersApartIn(text: string, record: Row = {}): Set<string> {
    const apart = new Set<string>();
    const held = this.senders.foundIn(text);
    if (held.length === 0) return apart;
    const looked = this.index.around(record).foundIn(text, []);
    const left = held.filter(
      ({ start, end }) => !looked.some((name) => name.start < end && start < name.end),
    );
    for (const key of keysOf(left, text)) apart.add(key);
    return apart;
  }
}
