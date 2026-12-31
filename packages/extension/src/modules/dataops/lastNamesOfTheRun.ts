/**
 * The last names a run looks for alone: those of the people a text's record
 * is about, wherever they stand and say their person, and that of anyone it
 * copies after a civility, "vu avec Mme Lindqvist" (`lastNameAlone`).
 *
 * A last name of several words is looked for whole, "de la Tour", and by each
 * of its words a person is called by: "Mme Garcia" is Ana Garcia Lopez. With
 * the "s" of a possession, "Lindqvists Paket", it is theirs too.
 *
 * A text is looked up for them word by word, and for anyone's after a civility
 * alone: its cost does not grow with the people held.
 *
 * Held for the time of a run, and never written, said nor logged.
 */

import type { SaysThere } from './besideAWordName.js';
import { mayBeACivility, mayBeAnHonorific } from './civilities.js';
import { isAGermanWord, isAParticle, isNoOnesName, readsAs } from './commonLastNames.js';
import { isFirstNameToo } from './commonWordNames.js';
import { CAPITAL } from './firstNameAlone.js';
import { isAFirstName } from './firstNamesKnown.js';
import { initialBeside } from './lastNameParts.js';
import { saysAfterACivility, saysInTheirText, type LastNameThere } from './lastNameAlone.js';
import { NamesByTheirLetters } from './namesCutShort.js';
import { isLookedForInALogin, type NameOfALogin } from './namesRunTogether.js';
import type { NamedInText } from './textRedaction.js';
import { mayBeATitle, mayBeATitleAfter } from './titlesOfPeople.js';

/** The most words of a last name. */
const MOST_WORDS = 6;

/** The fewest letters of a word of a last name looked for by itself, and of one that takes an "s". */
const PART_FEWEST = 3;
const STEM_FEWEST = 4;

/** A last name of someone, and what the run writes for it. */
export interface LastName {
  /** Its words, folded, a space between two. */
  readonly last: string;
  readonly written: string | null;
  /** Whether it says no one but after a civility: "Service", or whoever wrote in under a name no address proves. */
  readonly titled?: true;
  /** The same spelled with an apostrophe or a space more or less, likewise (`spellingsOf`). */
  readonly spelled?: readonly string[];
  /** The initials of their first names, each with the one written for it (`initialsOf`). */
  readonly initials?: string;
}

/** A last name, or a word of one, as a text is looked up for it. */
interface Looked extends NamedInText {
  readonly of: LastName;
}

/** The last names a text is looked up for, by their first word. */
export type LastNamesLooked = ReadonlyMap<string, readonly Looked[]>;

/** The same, others put among them as a text names them. */
export type LastNamesSoFar = Map<string, Looked[]>;

/** A text read word by word, as these names are looked for in it. */
export interface TextRead {
  readonly count: number;
  readonly words: readonly string[];
  readonly starts: readonly number[];
  readonly ends: readonly number[];
  /** The text, its spaces and hyphens written as such. */
  readonly plain: string;
  /** What stood right before it, of a part of a rich text. */
  readonly ahead: string;
  /** Whether one of its words may be an honorific, "Sato-san". */
  readonly hasAnHonorific: boolean;
  /** Whether every form a name is written in is read, the titles of `titlesOfPeople` among them. */
  readonly everyForm: boolean;
  /** Whether a word is the rest of one shortened, or is joined to another by an apostrophe. */
  isCutBefore(at: number): boolean;
  /** The name of `length` words that starts at a word, joined as a name's are. */
  name(at: number, length: number): string | undefined;
}

/** A last name found alone at a word of a text. */
export interface LastNameFound {
  of: LastName;
  /** The word past its end. */
  end: number;
  /** Where it ends in the text, the "s" of a possession out of it. */
  until: number;
}

/** What a last name is accepted for: its person, or a word that may be them as well. */
type Accepts = (says: SaysThere | undefined) => boolean;
export const SURELY: Accepts = (says) => says === 'person';
export const MAYBE: Accepts = (says) => says === 'person' || says === 'either';

/** The words a person is called by of a last name of several: "Garcia" and "Lopez", "Tour" of "de la Tour". */
function partsOf(words: readonly string[]): string[] {
  if (words.length < 2) return [];
  return words.filter(
    (word) => word.length >= PART_FEWEST && !isAParticle(word) && readsAs(word) !== 'small',
  );
}

/** Take a last name, whole and by its parts, among those a text is looked up for. */
function look(looked: Map<string, Looked[]>, of: LastName): void {
  const add = (words: readonly string[]): void => {
    const same = looked.get(words[0]);
    const one: Looked = { words, written: of.written, of };
    if (same) same.push(one);
    else looked.set(words[0], [one]);
  };
  const words = of.last.split(' ');
  add(words);
  for (const part of partsOf(words)) add([part]);
  for (const other of of.spelled ?? []) add(other.split(' '));
}

/** Last names as a text is looked up for them, put among others or by themselves. */
export function lookedUp(
  lasts: Iterable<LastName>,
  looked: LastNamesSoFar = new Map(),
): LastNamesLooked {
  for (const last of lasts) look(looked, last);
  return looked;
}

/** The last names of a run: see the module's comment. */
export class LastNamesOfTheRun {
  /** By the id of their person's record. */
  private readonly byId = new Map<string, LastName>();

  /** Of those a field of a record names whole, by the id of that record. */
  private readonly byField = new Map<string, LastName[]>();

  /** One person of each, and of each word a person is called by of a longer one. */
  private readonly byName = new Map<string, LastName>();
  private readonly byPart = new Map<string, LastName>();

  /** How many words the longest of several has, by its first one: after a civility, no more are read. */
  private readonly longest = new Map<string, number>();

  /** Those of anyone by their first letters, for one its field cut. */
  private readonly byLetters = new NamesByTheirLetters(this.byName);

  /** One person of each initial and last name, run together: whose a login made of the two is. */
  private readonly byLogin = new Map<string, LastName>();

  /** Whether it holds the last name of a record. */
  has(id: string): boolean {
    return this.byId.has(id);
  }

  /**
   * Take the last name of someone.
   *
   * @param id - The key of their record; absent, of no record a text may be about.
   * @param words - The words of the last name, folded.
   * @param written - What the run writes for it, or what says so once it knows.
   * @param of - The initials of their first name (`initialsOf`), the other
   *   spellings of it, and whether it says them after a civility alone.
   */
  add(
    id: string | undefined,
    words: readonly string[],
    written: string | null | (() => string | null),
    {
      initials = '',
      titled = false,
      spelled = [],
    }: { initials?: string; titled?: boolean; spelled?: readonly string[] } = {},
  ): void {
    const last = words.join(' ');
    const one: LastName = {
      last,
      written: typeof written === 'function' ? null : written,
      ...(titled || isNoOnesName(words) ? { titled: true } : {}),
      ...(initials === '' ? {} : { initials }),
      ...(spelled.length === 0 ? {} : { spelled }),
    };
    if (typeof written === 'function') Object.defineProperty(one, 'written', { get: written });
    if (id !== undefined) this.addTo(id, one);
    this.takeLogin(one);
    this.takeName(last, one);
    for (const each of spelled) this.takeName(each, one);
    for (const part of partsOf(words)) if (!this.byPart.has(part)) this.byPart.set(part, one);
  }

  private takeName(name: string, one: LastName): void {
    if (this.byName.has(name)) return;
    this.byName.set(name, one);
    if (!name.includes(' ')) return;
    const words = name.split(' ');
    const { length } = words;
    if (length > (this.longest.get(words[0]) ?? 1)) this.longest.set(words[0], length);
  }

  /** Take someone as a login may name them, by the initial of a first name of theirs and their last name. */
  takeLogin(one: LastName): void {
    const { last, initials = '', titled } = one;
    const letters = last.replaceAll(' ', '');
    if (initials === '' || titled || !isLookedForInALogin(letters)) return;
    for (let at = 0; at < initials.length; at += 2) {
      const login = initials[at] + letters;
      if (!this.byLogin.has(login)) this.byLogin.set(login, one);
    }
  }

  /** Whose last name and initial a login is made of. */
  ofALogin({ last, initial }: NameOfALogin): LastName | undefined {
    return this.byLogin.get(initial + last);
  }

  /** Take it for the person of a record; of one it holds already, the initial of another first name of theirs. */
  private addTo(id: string, one: LastName): void {
    const held = this.byId.get(id);
    if (held === undefined) this.byId.set(id, one);
    else if (held.last === one.last && one.initials && !held.initials?.includes(one.initials)) {
      this.byId.set(id, { ...held, initials: (held.initials ?? '') + one.initials });
    }
  }

  /** Take the last name of someone a field of a record names whole: its texts are about them as well. */
  addByField(id: string, one: LastName): void {
    this.takeLogin(one);
    const held = this.byField.get(id);
    if (!held) this.byField.set(id, [one]);
    else if (!held.some(({ last }) => last === one.last)) held.push(one);
  }

  /** The last names of the people a record is about: its own, then those its fields name. */
  of(id: string): readonly LastName[] {
    const own = this.byId.get(id);
    const named = this.byField.get(id) ?? [];
    return own ? [own, ...named] : named;
  }

  /** The last name of anyone, by its words, folded, a space between two. */
  named(last: string): LastName | undefined {
    return this.byName.get(last);
  }

  /**
   * The last name that stands after a civility at a word, of whoever it is:
   * of those the text's record is about first, else of anyone.
   */
  afterACivility(
    read: TextRead,
    at: number,
    about: LastNamesLooked,
    accepts: Accepts,
  ): LastNameFound | undefined {
    if (!mayBeCalledByTheirName(read, at)) return undefined;
    const theirs = longestAt(
      read,
      at,
      about,
      (there) =>
        // "Frau Martins", on Mr Martin's case, where the run holds a Mrs Martins.
        !(there.isOwned && this.byName.has(`${there.words.join(' ')}s`)) &&
        accepts(saysAfterACivility(there, true)),
      'titled',
    );
    if (theirs) return theirs;
    const most = this.longest.get(read.words[at]) ?? 1;
    for (let length = Math.min(most, read.count - at); length > 0; length--) {
      const name = read.name(at, length);
      if (name === undefined) continue;
      const found = this.heldAt(read, at, length, name);
      if (found && accepts(saysAfterACivility(thereOf(read, at, found), false))) return found;
    }
    return undefined;
  }

  /**
   * The last name that goes on past the end of a text cut by its field, after
   * a civility at a word, "Mme Vasseu", whoever's it is (`namesCutShort.ts`).
   *
   * @param about - Those the text's record is about, before anyone's.
   */
  cutAfterACivility(
    read: TextRead,
    at: number,
    start: string,
    about: readonly LastName[],
  ): { of: LastName; isAbout: boolean } | undefined {
    if (!mayBeCalledByTheirName(read, at)) return undefined;
    const theirs = about.find(({ last }) => goesOnPast(last, start));
    const [other] = theirs ? [] : this.byLetters.startingWith(start);
    const of = theirs ?? (other === undefined ? undefined : this.byName.get(other));
    const says = of && saysAfterACivility(thereCutAt(read, at), theirs !== undefined);
    return of && says === 'person' ? { of, isAbout: theirs !== undefined } : undefined;
  }

  /** The last name of anyone a text holds at a word, with the "s" of a possession or without. */
  private heldAt(
    read: TextRead,
    at: number,
    length: number,
    name: string,
  ): LastNameFound | undefined {
    const end = at + length;
    const until = read.ends[end - 1];
    const whole = this.byName.get(name) ?? (length === 1 ? this.byPart.get(name) : undefined);
    if (whole) return { of: whole, end, until };
    const stem = stemOf(name);
    const owner = stem === undefined ? undefined : this.byName.get(stem);
    return owner ? { of: owner, end, until: until - 1 } : undefined;
  }
}

/** Whether what stands beside a word may call someone by it: the word before it, or an honorific after. */
function mayBeCalledByTheirName(read: TextRead, at: number): boolean {
  const { words, count, everyForm } = read;
  if (read.hasAnHonorific) {
    for (let next = at + 1; next < count && next <= at + MOST_WORDS; next++) {
      if (mayBeAnHonorific(words[next]) || (everyForm && mayBeATitleAfter(words[next])))
        return true;
    }
  }
  if (at === 0) return read.ahead !== '';
  const mayCall = (word: string): boolean =>
    mayBeACivility(word) || (everyForm && mayBeATitle(word));
  if (mayCall(words[at - 1])) return true;
  return at > 1 && isAFirstName(words[at - 1]) && mayCall(words[at - 2]);
}

/** Whose last name is looked for: anyone's, that of someone the text is about, or theirs after a civility. */
type Whose = 'anyone' | 'theirs' | 'titled';

/**
 * A last name without the "s" of a possession. Of anyone's, none for a short
 * one, a word, or one that another last name is made from, "Martins"; in a
 * text about its person it is theirs, "Martins Paket", and after a civility
 * whatever word it is, "Frau Longs Paket".
 */
function stemOf(name: string, whose: Whose = 'anyone'): string | undefined {
  if (!name.endsWith('s') || name.endsWith('ss')) return undefined;
  const stem = name.slice(0, -1);
  if (whose !== 'titled' && name.length <= STEM_FEWEST) return undefined;
  if (whose !== 'anyone') return stem;
  if (isFirstNameToo(stem)) return undefined;
  const last = stem.slice(stem.lastIndexOf(' ') + 1);
  return readsAs(last) === 'name' || isAGermanWord(last) ? stem : undefined;
}

/** A last name found, as it is asked about. */
function thereOf(read: TextRead, at: number, { of, end, until }: LastNameFound): LastNameThere {
  const { plain, starts, words, ahead, everyForm: everyTitle } = read;
  const name = words.slice(at, end);
  if (until < read.ends[end - 1]) name[name.length - 1] = name[name.length - 1].slice(0, -1);
  const part = name.length < of.last.split(' ').length;
  const isOwned = until < read.ends[end - 1];
  return {
    text: plain,
    start: starts[at],
    end: until,
    words: name,
    part,
    ahead,
    isOwned,
    everyTitle,
  };
}

/** What stands from a word to the end of a text cut by its field, as a last name is asked about. */
function thereCutAt(
  { plain, starts, ends, words, count, ahead, everyForm: everyTitle }: TextRead,
  at: number,
): LastNameThere {
  return {
    text: plain,
    start: starts[at],
    end: ends[count - 1],
    words: words.slice(at),
    ahead,
    everyTitle,
  };
}

/** Whether a last name, or a word a person is called by of one of several, goes on past what a text holds of it. */
export function goesOnPast(last: string, start: string): boolean {
  if (last.length > start.length && last.startsWith(start)) return true;
  return partsOf(last.split(' ')).some((part) => part !== start && part.startsWith(start));
}

/** Whether what its field left of a last name says its person at a word, in a text about them. */
export const saysThemCut = (read: TextRead, at: number): boolean =>
  saysInTheirText(thereCutAt(read, at)) === 'person';

/** Where a last name looked for ends, when it stands at a word. */
function endOf(
  read: TextRead,
  at: number,
  { words, of }: Looked,
  whose: Whose,
): LastNameFound | undefined {
  const { length } = words;
  const name = read.name(at, length);
  if (name === undefined) return undefined;
  let end = at + length;
  if (name === words.join(' ')) {
    // Two of its words side by side are one name, in their order or not: "Lopez Garcia".
    // Each of them once: "Garcia Lopez. GARCIA LOPEZ Ana" says it twice, then her first name.
    const others = new Set(length === 1 && of.last.includes(' ') ? of.last.split(' ') : []);
    others.delete(name);
    for (let next = end; others.delete(read.words[next]); next++) {
      if (read.name(at, next + 1 - at) === undefined) break;
      if (!isAParticle(read.words[next])) end = next + 1;
    }
    return { of, end, until: read.ends[end - 1] };
  }
  const stem = stemOf(name, whose);
  if (stem === undefined || stem !== words.join(' ')) return undefined;
  // "Kleins Paket" with its capital alone: "kleins" is no word of a sentence, nor a name.
  if (
    whose !== 'titled' &&
    readsAs(words[length - 1]) !== 'name' &&
    !CAPITAL.test(read.plain.slice(read.starts[at], read.ends[at]))
  ) {
    return undefined;
  }
  return { of, end, until: read.ends[end - 1] - 1 };
}

/** The longest of the last names looked for that stands at a word and is accepted there. */
function longestAt(
  read: TextRead,
  at: number,
  looked: LastNamesLooked,
  accepts: (there: LastNameThere, of: LastName) => boolean,
  whose: Whose = 'anyone',
): LastNameFound | undefined {
  if (looked.size === 0) return undefined;
  const word = read.words[at];
  const stem = word.endsWith('s') ? looked.get(word.slice(0, -1)) : undefined;
  const same = looked.get(word);
  if (!same && !stem) return undefined;
  let best: LastNameFound | undefined;
  for (const one of [...(same ?? []), ...(stem ?? [])]) {
    const found = endOf(read, at, one, whose);
    if (!found || (best && found.end <= best.end)) continue;
    if (accepts(thereOf(read, at, found), one.of)) best = found;
  }
  return best;
}

/** The last name of someone a text's record is about, which says them at a word without a civility. */
export function lastNameAloneAt(
  read: TextRead,
  at: number,
  about: LastNamesLooked,
  accepts: Accepts,
): LastNameFound | undefined {
  if (about.size === 0) return undefined;
  const isTheirs = (there: LastNameThere, { titled, initials = '' }: LastName): boolean => {
    if (titled || read.isCutBefore(at)) return false;
    // "J. Young signs": beside their initial, the word is their name, whatever it says elsewhere.
    const { text, start, end } = there;
    const isSigned = initialBeside(text, start, end, initials) !== undefined;
    return accepts(isSigned ? 'person' : saysInTheirText(there));
  };
  return longestAt(read, at, about, isTheirs, 'theirs');
}

/**
 * The last name of someone a text has named already, by their two names or
 * after a civility, where it names them again: "Mme Lindqvist a appelé.
 * Lindqvist rappellera." One a sentence may say as well, or a first name as
 * often, is left there.
 */
export function lastNameAgainAt(
  read: TextRead,
  at: number,
  named: LastNamesLooked,
): LastNameFound | undefined {
  if (named.size === 0) return undefined;
  return longestAt(read, at, named, (there, { titled }) => {
    if (titled || read.isCutBefore(at)) return false;
    if (there.words.some((word) => readsAs(word) !== 'name' && !isAParticle(word))) return false;
    // Joined by a hyphen, another name; and "Martin" is a first name of anyone else.
    const { text, start, end, words } = there;
    if (text.charAt(start - 1) === '-' || text.charAt(end) === '-') return false;
    return !(words.length === 1 && isFirstNameToo(words[0])) && saysInTheirText(there) === 'person';
  });
}
