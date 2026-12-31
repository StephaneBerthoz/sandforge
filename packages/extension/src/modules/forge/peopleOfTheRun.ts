/**
 * The people a clone anonymized, looked for in the texts of its copies as the
 * run looked for them (`RunNames`): their first and last name in either order,
 * whatever the accents, whoever wrote in by a web form or an email in the
 * texts about that message alone unless the address they gave says the name is
 * theirs, the first or the last name alone of those a text's record points
 * at, or the record it is on, a case and its comment, the last name of anyone after a civility, "Mme Lindqvist", and two
 * words any sentence says, "luz roja", with a capital to each. What the run
 * leaves on purpose is no name left: a verification that looked for less
 * missed "DUPONT Marie", and one that looked for more counted the name of a
 * tool in a request to install it. And the half of a full name, where the text
 * the run read held it whole ({@link PeopleOfTheRun.halvesIn}).
 *
 * A name the run looks for nowhere, "Customer Service", is found all the same
 * by its words in their order (`RunFullNames`), as is any name of a run in the
 * mode `standard`, which reads no text for the names of its other records.
 *
 * A run that anonymizes everything reads the names a text writes otherwise
 * than by its letters, in the encoded words of an email, cut in two or run
 * together (`textAsRead.ts`), and so are they read here. The first and the
 * last name of someone side by side in a link are theirs too; the last name
 * alone is another's, which the run leaves:
 * "www.martinez-plomberie.example", on the case of Ana Martinez.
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
import { mayBeDrawn, mayBeDrawnAsLast } from '../autopilot/SmartAnonymizer.js';
import { halfNamesIn, isLeft, type HalfName } from '../dataops/halfNames.js';
import { fullNameOf, nameKeyOf, RunFullNames } from '../dataops/runFullNames.js';
import {
  idKey,
  isAWholeName,
  lastWordsOfAWhole,
  nameWordsOf,
  RunNames,
  wordsOfAFirstName,
  wordsOfALastName,
} from '../dataops/runNames.js';
import { cutShortLeftIn } from '../dataops/namesCutShort.js';
import { isFullName } from '../dataops/namesInLinks.js';
import { loginsIn } from '../dataops/namesRunTogether.js';
import { spelledApartIn } from '../dataops/namesSpelledApart.js';
import { readingsOf, wordsJoined } from '../dataops/textAsRead.js';
import {
  linesReadIn,
  namesApartIn,
  pageByItsCells,
  type NameFound,
  type NamesAround,
} from '../dataops/textRedaction.js';
import { linksOf, wordsOfLinks } from '../dataops/webAddresses.js';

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

/** The sign the key of a first name found alone begins with, before its folded words: no full name's (`nameKeyOf`). */
const ALONE = '\u0002';
const aloneKey = (words: string): string => ALONE + words;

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
 * What the halves of names a text may hold ({@link PeopleOfTheRun.halvesIn})
 * say of it once the names the run wrote are known: that a name was left; that
 * its words are for someone to read, where a word of one is also a name the
 * run draws; or nothing.
 *
 * @param isWritten - Whether the run wrote a name, by its key: a full one, or one of the two alone.
 */
export function halvesSay(
  halves: readonly HalfName[],
  isWritten: (key: string) => boolean,
): 'name' | 'words' | undefined {
  const isGiven = (key: string | undefined): boolean => key !== undefined && isWritten(key);
  const left = halves.filter((half) => isLeft(half, (name) => isGiven(nameKeyOf(name))));
  if (left.length === 0) return undefined;
  const isDrawn = ({ word }: HalfName): boolean =>
    mayBeDrawn(word) || isGiven(aloneKeyOf(word)) || isGiven(lastKeyOf(word));
  return left.every(isDrawn) ? 'words' : 'name';
}

/**
 * The keys of the names found in a text: a last name alone by the words that
 * stand there, "Lopez" of Ana Garcia Lopez. The first name beside it of
 * someone the run does not hold is no name of the run's, and two names run
 * together are read apart ({@link PeopleOfTheRun.foundIn}).
 */
const keysOf = (found: readonly NameFound[], text: string): string[] =>
  found.flatMap(({ replacement, alone, last, beside, together, start, end }) => {
    if (together !== undefined) return [];
    if (alone !== undefined) return [aloneKey(nameWordsOf(alone))];
    if (last !== undefined) return [LAST + nameWordsOf(text.slice(start, end))];
    return !beside && replacement.startsWith(MARK)
      ? [replacement.slice(MARK.length).replaceAll(BETWEEN, ' ')]
      : [];
  });

/** How a run read its texts for names, where not as each does by itself. */
interface HowTextsAreRead {
  /** What no name is looked for in: the links of a text; its addresses too for a caller that looks for them as such. */
  apart?: Apart;
  /** Whether every form a text writes a name in is read, its links among them: what a run that reads its texts for names does. */
  everyForm?: boolean;
}

/** The people of a run, each name by its key (`nameKeyOf`): see the module's comment. */
export class PeopleOfTheRun {
  private readonly index: RunNames;

  /** The names the index does not take. */
  private readonly inOrder = new RunFullNames();

  /** Of these, those whoever wrote in gave, by the message that holds each. */
  private readonly inTheirMessage = new Map<string, RunFullNames>();

  /** The names whoever wrote in gave, as the index takes one: for the texts about no message of theirs. */
  private readonly senders: RunNames;

  private readonly indexed = new Set<string>();
  private readonly keys = new Set<string>();

  private readonly apart: Apart;
  private readonly everyForm: boolean;

  /**
   * @param everything - Whether the run read its texts for the names of its other records.
   * @param most - The most people looked for as the run looks for them; those
   *   past it are looked for by their full name in its order alone.
   */
  constructor(
    private readonly everything: boolean,
    most = Infinity,
    { apart = linksOf, everyForm = everything }: HowTextsAreRead = {},
  ) {
    this.index = new RunNames(most, everyForm);
    this.senders = new RunNames(Infinity, everyForm);
    this.apart = apart;
    this.everyForm = everyForm;
  }

  /** The ways a text of the run reads: by its lines, as the run reads it, its markup saying nothing of a name. */
  private readingsOf(text: string, { isOfAName }: Pick<NamesAround, 'isOfAName'>): string[] {
    return this.everyForm ? readingsOf(text, undefined, isOfAName) : linesReadIn(text);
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

  /**
   * Whether the texts of the run are read for a name {@link foundIn} gives, by
   * its key: a full one said in its order alone, "Customer Service", is one no
   * run looks for, and leaves.
   */
  isLookedFor(key: string): boolean {
    return key.startsWith(ALONE) || isALastKey(key) || this.indexed.has(key);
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
   * with a last name alone is looked for by it, and by their whole name where
   * it holds both, "Edgar Quillon".
   */
  addPerson(id: string, first: unknown, last: unknown): string | undefined {
    this.called(aloneKeyOf(first), lastKeyOf(last));
    const key = fullNameOf(first, last);
    if (key === undefined) {
      if (!this.everything) return undefined;
      const whole = isAWholeName(first, last) ? nameKeyOf(last) : undefined;
      const take = (written: () => string | null): void =>
        this.index.addPerson({ id, first: null, last }, () => ({ first: null, last: written() }));
      if (whole === undefined) take(() => null);
      else this.keep(whole, take);
      return whole;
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

  /**
   * Note the people records point at, once taken, for the texts of those that
   * point at them: a comment is about whom its case is.
   */
  tie(records: Iterable<Row>): void {
    if (this.everything) for (const record of records) this.index.tie(record);
  }

  /** Whom the texts of a record are about, by the first fifteen characters of their ids: those it points at, then those these do. */
  aboutOf(record: Row): ReadonlySet<string> {
    return this.index.aboutOf(record);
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
    this.senders.addWhole(id, name, () => marked(key), { isAnyones: true });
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
    const found = new Set<string>();
    const take = (keys: Iterable<string>): void => {
      for (const key of keys) found.add(key);
    };
    const around = this.index.around(record);
    const own = this.inTheirMessage.get(idKey(String(record['Id'] ?? '')));
    const takeInOrder = (words: string): void => {
      take(this.inOrder.foundIn(words));
      take(own?.foundIn(words) ?? []);
    };
    takeInOrder(withoutThem(text, this.apart(text)));
    if (this.everyForm) take(keysOf(namesApartIn(text, around), text));
    /** The two names of someone, side by side in words. */
    const takeBoth = (words: string): void =>
      take(keysOf(around.foundIn(words, []).filter(isFullName), words));
    for (const lines of this.readingsOf(text, around)) {
      const names = around.foundIn(lines, this.apart(lines), [], '', '', this.everyForm);
      take(keysOf(names, lines));
      if (!this.everyForm) continue;
      takeInOrder(withoutThem(lines, this.apart(lines)));
      for (const { together } of names) if (together !== undefined) takeBoth(together);
      for (const words of wordsJoined(lines)) {
        takeInOrder(words);
        takeBoth(words);
      }
      for (const { login, isAPage } of loginsIn(lines, linksOf(lines))) {
        const { together, last } = around.loginOf?.(login, !isAPage) ?? {};
        if (together !== undefined) takeBoth(together);
        else if (last !== undefined) found.add(LAST + last);
      }
    }
    return found;
  }

  /**
   * The words of their full names a text held that may stand alone in what
   * the run made of it, "Bonjour Isaure Perrin" for Isaure Quillfeather
   * (`halfNames.ts`): {@link halvesSay} tells which were left. None of a run
   * that read no text for the names of its other records.
   *
   * @param before - The text as the run read it.
   * @param record - As {@link foundIn} takes it.
   */
  halvesIn(text: string, before: string, record: Row = {}): HalfName[] {
    if (!this.everything || text === before) return [];
    const { everyForm } = this;
    const around = this.index.around(record);
    const { foundIn } = around;
    return halfNamesIn(before, text, {
      around,
      // What the index writes for a name is its key, and no name of the text's.
      namesIn: (lines, apart) =>
        foundIn(lines, apart, [], '', '', everyForm).map((name) => ({ ...name, replacement: '' })),
      mayBeWritten: mayBeDrawnAsLast,
      everyForm,
    });
  }

  /**
   * The names a text may hold, by their keys, where the words say something
   * else as well and the run leaves them (`RunNames.doubtsIn`), and those its
   * links hold, a last name alone among them; with someone's two names each in
   * its cell or on its line of a page, "<td>Robert</td><td>Kesselring</td>",
   * two people as often, and those a text writes in a way the run leaves
   * (`spelledApartIn`). None of a run that read no text for the names of its other
   * records: each full name is looked for there as it is written, whatever its
   * words say.
   *
   * @param record - As {@link foundIn} takes it.
   */
  doubtsIn(text: string, record: Row = {}): Set<string> {
    if (!this.everything) return new Set();
    const around = this.index.around(record);
    const cells = this.everyForm ? pageByItsCells(text) : undefined;
    const readings = [...this.readingsOf(text, around), ...(cells === undefined ? [] : [cells])];
    const doubts = readings.flatMap((lines) =>
      keysOf(this.index.doubtsIn(lines, record, this.apart(lines), this.everyForm), lines),
    );
    for (const key of this.spelledApart(text, record)) doubts.push(key);
    const links = linksOf(text).map(([start, end]) => text.slice(start, end));
    if (links.length === 0) return new Set(doubts);
    const words = wordsOfLinks(links);
    const inLinks = keysOf(around.foundIn(words, []), words);
    return new Set([...doubts, ...inLinks, ...this.inOrder.foundIn(words)]);
  }

  /**
   * The names a text may write joined to other words, a letter at a time or for
   * two people at once: both names of anyone, and of whoever the record is
   * about a last name alone where its letters stand apart.
   */
  private spelledApart(text: string, record: Row): Set<string> {
    const read = this.everyForm ? spelledApartIn(text) : undefined;
    if (!read) return new Set();
    const both = read.both.flatMap((words) => [...this.foundIn(words)]);
    return new Set([...both, ...this.foundIn(read.whole.join(' '), record)]);
  }

  /**
   * What the end of its field left of a name at the end of a text, "Robert
   * Kess" (`cutShortLeftIn`). None of a run that read no text for the names of
   * its other records.
   *
   * @param length - The most characters its field takes.
   * @param before - The text as the run read it; absent where the run did not write it.
   */
  cutShortIn(
    text: string,
    record: Row | undefined,
    length: number | undefined,
    before?: string,
  ): 'name' | 'words' | undefined {
    if (!this.everyForm || length === undefined || (before ?? text).length < length)
      return undefined;
    return cutShortLeftIn(text, length, this.index.around(record ?? {}), before);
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
    const around = this.index.around(record);
    for (const lines of this.readingsOf(text, around)) {
      const held = this.senders.foundIn(lines);
      if (held.length === 0) continue;
      const looked = around.foundIn(lines, []);
      const left = held.filter(
        ({ start, end }) => !looked.some((name) => name.start < end && start < name.end),
      );
      for (const key of keysOf(left, lines)) apart.add(key);
    }
    return apart;
  }
}
