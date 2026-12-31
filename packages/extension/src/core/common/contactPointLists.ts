/**
 * The addresses, and the phone numbers, a field holds, each replaced by one
 * made up for it alone.
 *
 * An email's `ToAddress` holds as many addresses as it had recipients, and a
 * custom text named for an email or a phone holds whatever was typed in it.
 * Replaced as one value, a list became `fake_826b0470`, which is no address:
 * the target refused every email of a clone that anonymized, its relations
 * left out with them. Where it became an address, two recipients became one.
 *
 * One reading of such a field for every run that writes over it, whichever
 * makes the values up: what it holds, what stands around it that goes too — a
 * name before an address —, how the made-up ones are written, and how they are
 * held to the field.
 */

import { createHash, createHmac, randomBytes } from 'node:crypto';

import { EMAIL_ADDRESS } from '@sandforge/shared';

/** The domain no address under it is ever delivered to: `.invalid` never resolves (RFC 6761). */
export const NOWHERE = '@example.invalid';

/** What stands between two of a list, as an email's fields are written. */
const SEPARATOR = '; ';

/** An address and nothing else, a domain of one word among them. */
const WHOLE_ADDRESS = /^[^\s@<>"(),;:]+@[^\s@<>"(),;:]+$/;

/** An address after the name of whoever has it: `Jane Doe <jane@acme.com>`. */
const IN_BRACKETS = /<\s*(?:mailto:)?([^\s@<>]+@[^\s@<>]+?)\s*>/gi;

/** What stands around an address typed among other words. */
const AROUND_A_WORD = /^["'(<[]*(?:mailto:)?|["')>\].:]+$/gi;

/**
 * The parts of a list: at a semicolon, a comma or a line's end, but for one in
 * the quotes or the brackets of a name, `"Doe, Jane" <jane@acme.com>`.
 */
function partsOf(value: string): string[] {
  const parts: string[] = [];
  let from = 0;
  let quoted = false;
  let bracketed = false;
  for (let at = 0; at < value.length; at++) {
    const character = value[at];
    if (character === '"') quoted = !quoted;
    else if (character === '<') bracketed = true;
    else if (character === '>') bracketed = false;
    else if (/[;,\r\n]/.test(character) && !quoted && !bracketed) {
      parts.push(value.slice(from, at));
      from = at + 1;
    }
  }
  parts.push(value.slice(from));
  return parts;
}

/** The addresses of a part of a list: the one its brackets hold, or each it is written with. */
function addressesOfPart(part: string): string[] {
  if (!part.includes('@')) return [];
  const bracketed = [...part.matchAll(IN_BRACKETS)].map(([, address]) => address);
  if (bracketed.length > 0) return bracketed;
  return part
    .split(/\s+/)
    .filter((word) => word.includes('@'))
    .flatMap((word) => {
      const bare = word.replace(AROUND_A_WORD, '');
      return WHOLE_ADDRESS.test(bare)
        ? [bare]
        : [...word.matchAll(EMAIL_ADDRESS)].map(([address]) => address);
    });
}

/**
 * The addresses a value holds, in its order, without the names around them:
 * one twice in it is there twice. None where it holds none.
 */
export function addressesOf(value: string): string[] {
  // An address alone, as nearly every field holds it, is read at once.
  const whole = value.trim();
  if (WHOLE_ADDRESS.test(whole)) return [whole];
  return partsOf(value).flatMap(addressesOfPart);
}

/** How a list is held to its field. */
export interface ListRoom {
  /** The most characters the field takes; absent or zero, no bound. */
  readonly maxLength?: number | undefined;
  /** The characters an address ends up with, where the run still adds some to it; its own by default. */
  readonly takes?: (address: string) => number;
}

/** The hex digits a made-up address is told from another by, in its short form. */
const SHORT = 8;

/** The fewest letters and digits before the `@` that still tell a few hundred apart: with fewer, none is written. */
const SHORTEST = 4;

const digestOf = (address: string): string => createHash('sha256').update(address).digest('hex');

/** The short form of a made-up address, drawn from it alone. */
const shortOf = (address: string): string => `${digestOf(address).slice(0, SHORT)}${NOWHERE}`;

/**
 * A made-up address within the characters its field takes, always whole: the
 * address itself, or a shorter one drawn from it, as many characters before
 * the `@` as the field has room for. Never the start of one: held to 24
 * characters by its end, `user-db0a401b@example.invalid` became an address of
 * `example.in`, a domain anyone may own.
 *
 * @param maxLength - The most characters the field takes; absent or zero, no bound.
 * @returns Undefined where the field is too short for any.
 */
export function addressWithin(address: string, maxLength?: number): string | undefined {
  if (maxLength === undefined || maxLength <= 0 || address.length <= maxLength) return address;
  const room = maxLength - NOWHERE.length;
  if (room < SHORTEST) return undefined;
  if (room >= SHORT) return shortOf(address);
  // Of 36 signs rather than of 16: four then tell a million and a half apart.
  const drawn = BigInt(`0x${digestOf(address)}`).toString(36);
  return `${drawn.slice(-room)}${NOWHERE}`;
}

/**
 * A made-up value within the characters its field takes: an address whole
 * ({@link addressWithin}), or none; any other cut at its end, no character of
 * two halves cut.
 */
export function withinField(value: string, maxLength?: number): string {
  if (maxLength === undefined || maxLength <= 0 || value.length <= maxLength) return value;
  if (WHOLE_ADDRESS.test(value)) return addressWithin(value, maxLength) ?? '';
  return value.slice(0, maxLength).replace(/[\uD800-\uDBFF]$/, '');
}

/** The parts of a list, as many as a length takes: whole ones, those at its end left out. */
function heldTo(parts: string[], maxLength: number, takes: (part: string) => number): string[] {
  let length = parts.reduce((sum, part) => sum + takes(part) + SEPARATOR.length, -SEPARATOR.length);
  while (parts.length > 0 && length > maxLength) {
    length -= takes(parts.pop() ?? '') + SEPARATOR.length;
  }
  return parts;
}

/**
 * A value with each address it holds replaced by the one `made` gives it,
 * `a@…; b@…`, and nothing else of it kept. A value that holds no address is
 * given to `made` whole.
 *
 * Held to the field: where the made-up ones are longer than those they
 * replace, the last of them take a shorter form, as many as it takes, 150 of
 * which fit the 4,000 characters of an email's recipients. Past that the last
 * ones are left out: an address cut in two costs the record, or is another's.
 * In a field too short for even one, the first takes a shorter form still
 * ({@link addressWithin}).
 *
 * @param made - The address in place of one read; empty where the field is emptied.
 * @returns Empty when nothing was made up, or when the field holds not even one.
 */
export function eachAddress(
  value: string,
  made: (address: string) => string,
  { maxLength, takes = (address) => address.length }: ListRoom = {},
): string {
  const held = addressesOf(value);
  const written = (held.length > 0 ? held : [value.trim()])
    .map(made)
    .filter((address) => address !== '');
  if (maxLength === undefined || maxLength <= 0) return written.join(SEPARATOR);
  let over =
    written.reduce((sum, address) => sum + takes(address) + SEPARATOR.length, -SEPARATOR.length) -
    maxLength;
  for (let at = written.length - 1; at >= 0 && over > 0; at--) {
    const short = shortOf(written[at]);
    if (takes(short) >= takes(written[at])) continue;
    over -= takes(written[at]) - takes(short);
    written[at] = short;
  }
  const [first] = written;
  const kept = heldTo(written, maxLength, takes);
  if (kept.length > 0 || first === undefined) return kept.join(SEPARATOR);
  return WHOLE_ADDRESS.test(first) ? (addressWithin(first, maxLength) ?? '') : '';
}

/**
 * A made-up value an email field takes: itself when it is an address, or the
 * part before the `@` of one, as a digest, a mask or `[REDACTED]` is no address
 * and costs the record. An empty value stays so.
 */
export function asAddress(value: string): string {
  if (value === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return value;
  const local = value
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .slice(0, 64)
    .replace(/^[._]+|[._]+$/g, '');
  return `${local || 'anonymized'}${NOWHERE}`;
}

/**
 * A phone number within a text: seven digits or more, `+` before them or not,
 * with up to two separators between two digits — `+33 (0)6 12 34 56 78`,
 * `06.12.34.56.78`, `555-0100 1234`. A run that starts in the middle of a
 * longer one of digits is no number of its own. The digits of any script
 * count, `٠٥٠ ١٢٣ ٤٥٦٧`: the number they write is dialled all the same. So do
 * the full-width signs typed with full-width digits, `０９０－１２３４－５６７８`, and
 * the long vowel mark or the minus a Japanese keyboard gives for a hyphen.
 */
export const PHONE_IN_TEXT =
  /[+\uff0b]?(?<!\p{Nd})\p{Nd}(?:[\s.()/\uff08\uff09\uff0d-\uff0f\u30fc\u2212-]{0,2}\p{Nd}){6,}/gu;

/** The most digits a phone number has, and the fewest one typed in a list has. */
const PHONE_DIGITS = { most: 15, least: 7 } as const;

/**
 * The digits of a value, of whatever script: what two writings of one number
 * share. Those of ASCII alone made one number of all the ones typed in
 * Arabic digits, which have none.
 */
export const digitsOf = (text: string): string => text.replace(/\P{Nd}/gu, '');

const digitsIn = (text: string): number => [...digitsOf(text)].length;

/** The numbers of a value, in its order: two run together by a slash or a line's end are two. */
export function numbersOf(value: string): string[] {
  return partsOf(value).flatMap((part) =>
    (part.match(PHONE_IN_TEXT) ?? []).flatMap((run) => {
      if (digitsIn(run) <= PHONE_DIGITS.most) return [run];
      const cut = run.split(/\s*\/\s*/);
      return cut.every((number) => digitsIn(number) >= PHONE_DIGITS.least) ? cut : [run];
    }),
  );
}

/**
 * A value that holds several phone numbers with each replaced by the one
 * `made` gives it, `+33…; +33…`, and nothing else of it kept; undefined for
 * one that holds a single number or none, which is not a list. Held to the
 * field by leaving out the last ones, never by cutting one.
 */
export function eachNumber(
  value: string,
  made: (number: string) => string,
  { maxLength }: Pick<ListRoom, 'maxLength'> = {},
): string | undefined {
  const held = numbersOf(value);
  if (held.length < 2) return undefined;
  const written = held.map(made).filter((number) => number !== '');
  return (
    maxLength === undefined || maxLength <= 0
      ? written
      : heldTo(written, maxLength, (number) => number.length)
  ).join(SEPARATOR);
}

/** The endings a run makes an address unreachable with, on one of the source's. */
const MADE_UNREACHABLE = /(\.[^.@]+)\.(?:invalid|test)$/;

/** An address as two places that hold it compare, whether a stage before made it unreachable or not. */
const keyOf = (address: string): string =>
  address.trim().toLowerCase().replace(MADE_UNREACHABLE, '$1');

/**
 * Addresses a book keeps: a run in slices over millions of records keeps no
 * more. Past them each address is still given the one drawn from it, wherever
 * it stands, but no longer the one its own record was given.
 */
const MOST_KEPT = 200_000;

/**
 * An address given, as a run keeps it for the one that carries it on: the
 * made-up one, under a digest of the source's drawn with the book's key.
 * Neither the source's address nor a record's id is in it.
 */
export interface AddressKept {
  at: string;
  made: string;
  /** A digest of the record whose email it is. */
  of?: string;
  ahead?: true;
}

/** What a kept record's digest starts with, which no record's id does. */
const KEPT_RECORD = '#';

/** The digest a record is kept by. */
const recordDigest = (record: string): string =>
  createHash('sha256').update(record).digest('hex').slice(0, 12);

/** Whether an address is the email of `record`, as this book or an earlier one met it. */
const isOf = (of: string, record: string): boolean =>
  of.startsWith(KEPT_RECORD) ? of === KEPT_RECORD + recordDigest(record) : of === record;

/** The made-up address of one of the source, and whose own it is. */
interface Given {
  made: string;
  /** The record whose email it is, or its digest where an earlier book met it; absent while none was met. */
  of?: string;
  /** Whether it was drawn before that record was met. */
  ahead?: true;
}

/**
 * The made-up address each one of the source was given in a run, so that it
 * is the same wherever the run meets it: the email of a contact, the
 * recipients of the emails they had, the web form they wrote by, a text that
 * names them. The platform ties an email to a contact by the address the two
 * share.
 *
 * A record's own email comes from the person made up for it. An address met
 * first elsewhere is drawn from itself, and the first record it turns out to
 * be the email of takes it; another record that shares it keeps its own.
 */
export class AddressBook {
  private readonly given = new Map<string, Given>();
  private readonly key: string;

  /** What earlier parts of the run gave, by the digest it is kept under. */
  private readonly earlier = new Map<string, Given>();

  /** Told of each address given, and of each given otherwise: see {@link tell}. */
  private told?: (kept: AddressKept) => void;

  /** @param key - What an address is drawn with; omitted, a random one, so one run's say nothing of another's. */
  constructor(key: string = randomBytes(32).toString('hex')) {
    this.key = key;
  }

  /** The address drawn from one of the source, the same whatever was given before. */
  drawn(address: string): string {
    const token = createHmac('sha256', this.key)
      .update(`address:${keyOf(address)}`)
      .digest('hex');
    return `fake_${token.slice(0, 8)}${NOWHERE}`;
  }

  /** The made-up address of one already met. */
  known(address: string): string | undefined {
    return this.find(keyOf(address))?.made;
  }

  /** What an address is kept under for the run that carries this one on. */
  private keptUnder(key: string): string {
    return createHmac('sha256', this.key).update(`kept:${key}`).digest('hex').slice(0, 16);
  }

  private find(key: string): Given | undefined {
    const given = this.given.get(key);
    if (given !== undefined || this.earlier.size === 0) return given;
    const before = this.earlier.get(this.keptUnder(key));
    if (before !== undefined) this.given.set(key, before);
    return before;
  }

  /**
   * Tell each address given from here on, as the run that carries this one on
   * takes it ({@link goOnFrom}); the last word on an address stands.
   */
  tell(listener: (kept: AddressKept) => void): void {
    this.told = listener;
  }

  /**
   * Go on from the addresses earlier parts of the run gave, drawn with the
   * same key: each is given again wherever its own is met.
   */
  goOnFrom(kept: Iterable<AddressKept>): void {
    for (const { at, made, of, ahead } of kept) {
      this.earlier.set(at, {
        made,
        ...(of !== undefined ? { of: KEPT_RECORD + of } : {}),
        ...(ahead ? { ahead } : {}),
      });
    }
  }

  private say(key: string, { made, of, ahead }: Given): void {
    if (!this.told) return;
    const record = of?.startsWith(KEPT_RECORD)
      ? of.slice(KEPT_RECORD.length)
      : of && recordDigest(of);
    this.told({
      at: this.keptUnder(key),
      made,
      ...(record ? { of: record } : {}),
      ...(ahead ? { ahead } : {}),
    });
  }

  /**
   * The made-up address of one met anywhere but in its own record's email.
   *
   * @param drawn - What one met for the first time is given.
   */
  of(address: string, drawn: string = this.drawn(address)): string {
    const known = this.known(address);
    if (known !== undefined) return known;
    this.keep(keyOf(address), { made: drawn });
    return drawn;
  }

  /**
   * The made-up address of a record's own email.
   *
   * @param record - The record's id in the source.
   * @param drawn - The address of the person made up for it.
   */
  own(address: string, record: string, drawn: string): string {
    const key = keyOf(address);
    const known = this.find(key);
    if (known === undefined) {
      this.keep(key, { made: drawn, of: record });
      return drawn;
    }
    if (known.of === undefined) {
      known.of = record;
      known.ahead = true;
      this.say(key, known);
    }
    if (!isOf(known.of, record)) return drawn;
    if (known.ahead !== true && known.made !== drawn) {
      known.made = drawn;
      this.say(key, known);
    }
    return known.made;
  }

  /** Forget every address. */
  clear(): void {
    this.given.clear();
    this.earlier.clear();
  }

  private keep(key: string, given: Given): void {
    if (this.given.size >= MOST_KEPT) return;
    this.given.set(key, given);
    this.say(key, given);
  }
}
