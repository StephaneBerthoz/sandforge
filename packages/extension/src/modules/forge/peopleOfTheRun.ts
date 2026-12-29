/**
 * The people a clone anonymized, looked for in the texts of its copies as the
 * run looked for them (`RunNames`): their first and last name in either order,
 * whatever the accents, whoever wrote in by a web form or an email in the
 * texts about that message alone unless the address they gave says the name is
 * theirs, the first name alone of those a text's record points at, and two
 * words any sentence says, "luz roja", with a capital to each. What the run
 * leaves on purpose is no name left: a verification that looked for less
 * missed "DUPONT Marie", and one that looked for more counted the name of a
 * tool in a request to install it.
 *
 * A name the run looks for nowhere, "Customer Service", is found all the same
 * by its words in their order (`RunFullNames`), as is any name of a run in the
 * mode `standard`, which reads no text for the names of its other records.
 *
 * Two other things are read apart, for someone to look at: the names whoever
 * wrote in gave, in the texts the run leaves them in, a person's now and then
 * ({@link PeopleOfTheRun.sendersApartIn}); and the words that may be a name of
 * the run or a sentence's, which the run leaves too, "please mark stone"
 * ({@link PeopleOfTheRun.doubtsIn}).
 *
 * Held for the time of a verification, never written, said nor logged.
 */

import {
  addressOfASender,
  isTypedByASender,
  recordsOfTheMessage,
} from '../dataops/everyPersonalField.js';
import { fullNameOf, nameKeyOf, RunFullNames } from '../dataops/runFullNames.js';
import { idKey, RunNames, wordsOfAFirstName } from '../dataops/runNames.js';
import type { NameFound } from '../dataops/textRedaction.js';

type Row = Readonly<Record<string, unknown>>;

/** What the index writes for a name: its key, after a sign no text has, so that none reads as written already. */
const MARK = '\u0001';

/** The key of a first name found alone, by its folded words: no full name's (`nameKeyOf`). */
const aloneKey = (words: string): string => `\u0002${words}`;

/** The key a first name is found alone by; undefined for one no text is read for so. */
export function aloneKeyOf(first: unknown): string | undefined {
  const words = wordsOfAFirstName(first);
  return words && aloneKey(words.join(' '));
}

/** The keys of the names the index found. */
const keysOf = (found: readonly NameFound[]): string[] =>
  found.flatMap(({ replacement, alone }) => {
    if (alone !== undefined) return [aloneKey(alone)];
    return replacement.startsWith(MARK) ? [replacement.slice(MARK.length)] : [];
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
   */
  constructor(
    private readonly everything: boolean,
    most = Infinity,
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

  /** Whether one of them has the name of a key, a first name's ({@link aloneKeyOf}) among them. */
  has(key: string): boolean {
    return this.keys.has(key);
  }

  /** Note the first name of someone, by which they are found alone. */
  private called(first: unknown): void {
    const key = aloneKeyOf(first);
    if (key !== undefined) this.keys.add(key);
  }

  /** Take a name by its key, where the index does not take it. */
  private keep(key: string, index: (written: () => string) => void): void {
    this.keys.add(key);
    if (this.everything) {
      index(() => {
        this.indexed.add(key);
        return `${MARK}${key}`;
      });
    }
  }

  /** Take a person of two names; their key, undefined for no full name. */
  addPerson(id: string, first: unknown, last: unknown): string | undefined {
    this.called(first);
    const key = fullNameOf(first, last);
    if (key === undefined) return undefined;
    this.keep(key, (written) =>
      this.index.addPerson({ id, first, last }, () => ({ first: written(), last: null })),
    );
    if (!this.indexed.has(key)) this.inOrder.add(key);
    return key;
  }

  /** Take a name one field holds whole. */
  addWhole(id: string, name: unknown): void {
    const key = nameKeyOf(name);
    if (key === undefined) return;
    this.called(key.split(' ')[0]);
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
    const key = nameKeyOf(name);
    if (key === undefined) return;
    const address = record[addressOfASender(field) ?? ''];
    this.keep(key, (written) =>
      this.index.addSender(recordsOfTheMessage(record), name, written, address),
    );
    this.senders.addWhole(id, name, () => `${MARK}${key}`);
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
    const found = this.inOrder.foundIn(text);
    if (!this.everything) return found;
    for (const key of keysOf(this.index.around(record).foundIn(text, []))) found.add(key);
    const own = this.inTheirMessage.get(idKey(String(record['Id'] ?? '')));
    for (const key of own?.foundIn(text) ?? []) found.add(key);
    return found;
  }

  /**
   * The names a text may hold, by their keys, where the words say something
   * else as well and the run leaves them (`RunNames.doubtsIn`). None of a run
   * that read no text for the names of its other records: each full name is
   * looked for there as it is written, whatever its words say.
   *
   * @param record - As {@link foundIn} takes it.
   */
  doubtsIn(text: string, record: Row = {}): Set<string> {
    return new Set(this.everything ? keysOf(this.index.doubtsIn(text, record)) : []);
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
    for (const { start, end, replacement } of held) {
      if (looked.some((name) => name.start < end && start < name.end)) continue;
      apart.add(replacement.slice(MARK.length));
    }
    return apart;
  }
}
