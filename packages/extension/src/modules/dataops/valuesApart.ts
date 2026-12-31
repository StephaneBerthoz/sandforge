/**
 * What a masking writes in a field where no two records may hold one value,
 * or which holds fewer characters than its method writes.
 *
 * Mask writes `********` over every identity number, a fixed value is the same
 * on every record, and Truncate or Preserve Format often are. In a field the
 * org holds unique, the first record took it and the org refused every other
 * whole: three contacts masked together, and two of them kept their names,
 * emails and phones for the sake of one passport number.
 *
 * So the first record of a value takes what the method writes, as it did, and
 * any other a value made up for it: drawn from the value it replaces and the
 * run's key, so the same person is given the same one across the slices of a
 * run and in its resume, and never the value it replaces. Letters and digits
 * in a text, an address no mail reaches in an email field, a number in a
 * number field, each within the field's length. Two values that differ by case
 * alone count as one: an org compares most unique fields that way.
 *
 * A number field its name gives to a person's number takes one made up
 * whether the org holds it unique or not ({@link ValuesApart.personalNumber}):
 * the same for the same number, whatever the field, and in a unique field no
 * two the same.
 */

import { createHmac } from 'node:crypto';
import {
  personalNumberOf,
  type DataOpsAnonymizationRule,
  type PersonalNumberKind,
} from '@sandforge/shared';
import { DistinctPseudonyms } from '../forge/uniquePersonalFields.js';
import { holdsNumber, holdsText, type RuleOnItsField } from './fieldTakes.js';
import { numberInPlaceOf, phoneAsTyped, phoneInPlaceOf } from './madeUpNumbers.js';
import { methodsThatDo } from './methodsThatDo.js';

/** The most digits of a made-up number: every whole number of that many is exact. */
const MOST_DIGITS = 15;

/** From how many digits a made-up number keeps the count of the one it replaces: fewer meet too often. */
const ENOUGH_DIGITS = 9;

/** How many draws a value is given before its field is said full. */
const DRAWS = 64;

/** The most values of one field remembered, as `DistinctPseudonyms` remembers its own. */
const REMEMBERED = 1 << 20;

/** From how many characters two pseudonyms never meet, so that none is remembered. */
const NEVER_MEET_FROM = 16;

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

const DIGITS = '0123456789';

/** A value that is an address and nothing else. */
const ADDRESS = /^[^\s@]+@[^\s@]+$/;

/** Why a value was made up in place of what the method writes. */
export type ApartWhy = 'repeats' | 'too-long';

/** Per field, the records given a made-up value in place of what the method writes. */
export interface GivenApart {
  objectApiName: string;
  fieldApiName: string;
  method: DataOpsAnonymizationRule['method'];
  why: ApartWhy;
  records: number;
  /** The methods to give the field in its place. */
  methods: DataOpsAnonymizationRule['method'][];
}

/** The letters an identity number opens with, three at most, then six digits or more: of no one alone. */
const CODE_OF_A_NUMBER = /^(\p{L}{1,3})[\s-]?(?=\p{N}(?:\P{N}?\p{N}){5})[^@]*$/u;

/** Characters past which a value is a text, whose layout is its own. */
const LONGEST_LAYOUT = 40;

/**
 * The layout of a value, as a rule on its format sees it: an `A` or an `a` for
 * a letter, a `9` for a digit, the rest as it is; nothing for a longer text.
 *
 * @param codeKept - Whether the letters a number opens with stay ({@link CODE_OF_A_NUMBER}).
 */
export function layoutOf(read: unknown, codeKept = false): string {
  const value = String(read);
  if (value.length > LONGEST_LAYOUT) return '';
  const code = (codeKept && CODE_OF_A_NUMBER.exec(value)?.[1]) || '';
  return (
    code +
    value
      .slice(code.length)
      .replace(/\p{Lu}|\p{L}|\p{N}/gu, (each) =>
        /\p{N}/u.test(each) ? '9' : /\p{Lu}/u.test(each) ? 'A' : 'a',
      )
  );
}

/** The values of a run, field by field, kept apart where they must be. One per run. */
export class ValuesApart {
  /** Per field, whose value each one written stands for, as a digest. */
  private readonly holders = new Map<string, Map<string, string>>();

  private readonly pseudonyms: DistinctPseudonyms;

  private readonly given = new Map<string, GivenApart>();

  /**
   * @param key - What the values are drawn with: the run's.
   * @param most - The most values of one field remembered.
   * @param numberOf - The number the run writes in place of a phone, so that a
   *   mobile held as a number is given the one of the phone fields and of the
   *   texts that hold it; absent, or giving none, each is drawn with the key.
   */
  constructor(
    private readonly key: string,
    private readonly most = REMEMBERED,
    private readonly numberOf?: (written: string) => string | null | undefined,
  ) {
    this.pseudonyms = new DistinctPseudonyms(key, most);
  }

  /**
   * What goes in the field of `rule` for a record that holds `read`: `written`,
   * what its method writes, or a value made up for the record where the field
   * does not take it.
   *
   * @param apart - Whether an External ID is kept apart too: a run that masks
   *   everything does, and one of a template's rules writes what they say.
   * @param counted - False for a record made up ahead of its turn, counted when it comes.
   */
  of(
    rule: RuleOnItsField,
    read: unknown,
    written: unknown,
    apart = false,
    counted = true,
  ): unknown {
    const { takes } = rule;
    if (!takes || !holdsSomething(read) || !holdsSomething(written)) return written;
    const once = takes.unique === true || (apart && takes.externalId === true);
    const number = holdsNumber(takes.type);
    if (number && !once) return written;
    if (!number && !holdsText(takes.type)) return written;
    const fits = number ? isNumber(written) : lengthFits(String(written), takes.length);
    if (fits && !once) return written;
    // A digest of 128 bits is no other value's: none is remembered for it.
    if (fits && !number && rule.method === 'hash') return written;
    if (fits && this.takenBy(rule, String(read), String(written))) return written;
    const madeUp = this.madeUp(rule, read);
    if (madeUp === undefined) return takes.required ? written : null;
    if (counted && !(number && !fits)) this.count(rule, fits ? 'repeats' : 'too-long');
    return madeUp;
  }

  /**
   * The number the field of `rule` takes in place of the person's it holds,
   * `read`: never the one read, and the same for the same one in every field
   * of the run. Of a field no two records may hold one number of, no other
   * record's. A 0 is nobody's number, and stays.
   *
   * @param apart - Whether an External ID is kept apart too, as {@link of} reads it.
   * @param attempt - Another number for each, where the org refused the one before.
   * @param said - What the field holds, where the rule says it itself, whatever
   *   its name: a phone, under a rule that writes one.
   * @returns Null where no made-up one is left or fits the field, and
   *   undefined for a field whose name gives it to no person's number, or
   *   that holds none.
   */
  personalNumber(
    rule: RuleOnItsField,
    read: unknown,
    apart = false,
    attempt = 0,
    said?: PersonalNumberKind,
  ): number | null | undefined {
    const { fieldApiName, takes = {} } = rule;
    if (!holdsSomething(read)) return undefined;
    const held = Number(read);
    const kind = said ?? personalNumberOf(fieldApiName, takes.type ?? '', { digits: takes.digits });
    if (kind === undefined || !Number.isFinite(held)) return undefined;
    if (held === 0) return held;
    const once = takes.unique === true || (apart && takes.externalId === true);
    const given =
      kind === 'phone' && attempt === 0 ? this.numberOf?.(phoneAsTyped(held)) : undefined;
    for (let draw = 0; draw < DRAWS; draw++) {
      // Drawn from the number, not from its field: held by two objects, it stays one.
      const drawn = this.digest(`${kind}|${attempt * DRAWS + draw}|${held}`).readBigUInt64BE();
      const madeUp =
        given && draw === 0
          ? phoneInPlaceOf(held, takes.digits, given)
          : numberInPlaceOf(kind, held, takes.digits, drawn);
      if (madeUp === null) break;
      if (madeUp === held) continue;
      if (!once || this.takenBy(rule, String(held), String(madeUp))) return madeUp;
    }
    // Few numbers are kept for fiction: the org refuses the record without one, or with another's.
    if (takes.required !== true) return null;
    return (this.madeUp(rule, held, attempt) as number | undefined) ?? null;
  }

  /**
   * A value made up for the field of `rule`, the same for the same `read`
   * whenever it is asked with the same `attempt`, and no other record's of the
   * run; undefined when the field has none left.
   *
   * @param attempt - Another value for each, where the org refused the one before.
   * @param likeIt - Whether it is written in the layout of `read`: a letter
   *   for a letter, a digit for a digit, the rest kept, as a rule on the
   *   format of an identity number asks for; from the second attempt on, the
   *   letters an identity number opens with are kept too, a country's or a
   *   kind of number's, which such a rule spells out.
   */
  madeUp(
    rule: RuleOnItsField,
    read: unknown,
    attempt = 0,
    likeIt = false,
  ): string | number | undefined {
    const { objectApiName, fieldApiName, takes = {} } = rule;
    const value = String(read);
    for (let draw = 0; draw < DRAWS; draw++) {
      const n = attempt * DRAWS + draw;
      const drawn = holdsNumber(takes.type)
        ? this.number(rule, value, n, likeIt)
        : likeIt
          ? this.like(rule, value, n, attempt > 0)
          : this.pseudonyms.of(
              objectApiName,
              fieldApiName,
              n === 0 ? value : `${value}\n${n}`,
              takes.length,
              takes.type,
            );
      if (drawn === null) return undefined;
      const text = String(drawn);
      if (text.toLowerCase() === value.trim().toLowerCase()) continue;
      const meets = likeIt || typeof drawn === 'number' || text.length < NEVER_MEET_FROM;
      if (!meets || this.takenBy(rule, value, text)) return drawn;
    }
    return undefined;
  }

  /** Per field, how many records were given a made-up value, and why. */
  said(): GivenApart[] {
    return [...this.given.values()].map((each) => ({ ...each }));
  }

  /** Take `written` for the record that held `read`: false when it stands for another's. */
  private takenBy(rule: RuleOnItsField, read: string, written: string): boolean {
    const scope = scopeOf(rule);
    const holders = this.holders.get(scope) ?? new Map<string, string>();
    this.holders.set(scope, holders);
    const as = written.trim().toLowerCase();
    // A digest, never the value: nothing read from the org is kept in a run's memory.
    const holder = this.digest(`holder|${scope}|${read}`).toString('base64url').slice(0, 16);
    const known = holders.get(as);
    if (known !== undefined) return known === holder;
    if (holders.size < this.most) holders.set(as, holder);
    return true;
  }

  /**
   * `read` with each letter and each digit drawn again; an address goes where
   * no mail reaches it.
   *
   * @param codeKept - Whether the letters a number opens with stay ({@link CODE_OF_A_NUMBER}).
   */
  private like(rule: RuleOnItsField, read: string, n: number, codeKept: boolean): string | null {
    const at = ADDRESS.test(read) ? read.lastIndexOf('@') : -1;
    const code = (codeKept && CODE_OF_A_NUMBER.exec(read)?.[1]) || '';
    const own = at < 0 ? read.slice(code.length) : read.slice(0, at);
    let drawn = 0;
    let digest: Buffer = Buffer.alloc(0);
    const next = (of: string): string => {
      if (drawn % 32 === 0) digest = this.digest(`like|${scopeOf(rule)}|${n}|${drawn}|${read}`);
      return of[digest[drawn++ % 32] % of.length];
    };
    const like = own.replace(/\p{Lu}|\p{L}|\p{N}/gu, (each) =>
      next(/\p{N}/u.test(each) ? DIGITS : /\p{Lu}/u.test(each) ? LETTERS.toUpperCase() : LETTERS),
    );
    const written = at < 0 ? code + like : `${like}@example.invalid`;
    return drawn > 0 && lengthFits(written, rule.takes?.length) ? written : null;
  }

  /**
   * A whole number of as many digits as the one read, or as the field takes
   * where those are few and the layout is not asked for. Where nothing says
   * how many it takes, the one read does: it fits.
   */
  private number(rule: RuleOnItsField, read: string, n: number, likeIt: boolean): number {
    const digits = /^-?(\d+)/.exec(read)?.[1].length ?? 1;
    const most = Math.min(rule.takes?.digits ?? digits, MOST_DIGITS);
    const width = likeIt || digits >= ENOUGH_DIGITS ? Math.min(digits, most) : most;
    const least = 10n ** BigInt(width - 1);
    const drawn = this.digest(`number|${scopeOf(rule)}|${n}|${read}`).readBigUInt64BE();
    return Number(least + (drawn % (9n * least)));
  }

  private digest(input: string): Buffer {
    return createHmac('sha256', this.key).update(input).digest();
  }

  private count(rule: RuleOnItsField, why: ApartWhy): void {
    const { objectApiName, fieldApiName, method } = rule;
    const key = `${scopeOf(rule)}|${why}`;
    const known = this.given.get(key);
    if (known) known.records++;
    else {
      const methods = methodsThatDo(rule, why);
      this.given.set(key, { objectApiName, fieldApiName, method, why, records: 1, methods });
    }
  }
}

function scopeOf({ objectApiName, fieldApiName }: RuleOnItsField): string {
  return `${objectApiName}.${fieldApiName}`;
}

function holdsSomething(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '' && typeof value !== 'boolean';
}

function lengthFits(value: string, length: number | undefined): boolean {
  return length === undefined || value.length <= length;
}

function isNumber(value: unknown): boolean {
  return (
    typeof value === 'number' || (String(value).trim() !== '' && Number.isFinite(Number(value)))
  );
}
