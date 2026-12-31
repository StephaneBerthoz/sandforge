/**
 * The fictional numbers a run writes over those it reads, drawn as a clone
 * draws them (`ContactPointNeutralizer`): in the range the French regulator
 * keeps for fiction, in the layout of the number each replaces, the same for
 * the same number throughout the run, and never one for two. What a masking in
 * place and an Autopilot run write in a phone field, and what a masking writes
 * again where the org refused a number.
 */

import { createHmac } from 'node:crypto';

import { eachNumber, numbersOf, type AddressKept } from '../../core/common/contactPointLists.js';
import {
  inTheRangeOfFiction,
  isNumberOfNoOne,
  numberOfNoOne,
  numberWithin,
} from '../../core/common/numbersOfNoOne.js';
import { nationalNumberOf } from '../../core/common/phoneNumbers.js';
import { inLayoutOf, isFictionalNumber, reachesNobody } from '../../core/common/numberLayout.js';
import { ContactPointNeutralizer } from '../forge/stages/ContactPointNeutralizer.js';

/**
 * The fictional numbers of a run, the same for the same number, drawn with a
 * key of their own derived from the run's. The range holds ten thousand of
 * them, and a run masks more contacts than that: past them, each number read
 * takes one no country gives (`numbersOfNoOne.ts`), its own still.
 */
export class FictionalNumbers {
  private readonly inTheRange: ContactPointNeutralizer;
  private readonly key: string;

  /**
   * @param key - What the run hashes with.
   * @param anyWriting - Whether one number is one however it is typed, as the
   *   mode `everything` asks, rather than one for each writing of it.
   */
  constructor(key: string, anyWriting = false) {
    this.key = createHmac('sha256', key).update('fictional numbers').digest('hex');
    this.inTheRange = new ContactPointNeutralizer(this.key, { anyWriting, textsKeepTheirs: true });
  }

  /** Tell each number of the range given from here on ({@link ContactPointNeutralizer.tell}); past it, the key alone draws them. */
  tell(listener: (kept: AddressKept) => void): void {
    this.inTheRange.tell(listener);
  }

  /** Go on from those the parts of the run before this one gave ({@link ContactPointNeutralizer.goOnFrom}). */
  goOnFrom(kept: Iterable<AddressKept>): void {
    this.inTheRange.goOnFrom(kept);
  }

  /**
   * The number written over the whole value of a phone field: a number and no
   * word beside it, one drawn from the words where the value holds no digit.
   *
   * @param maxLength - The most characters the field takes; absent, no bound.
   * @param unique - No two records may hold one value of the field: two that
   *   differ by their words alone take two numbers.
   * @returns The number, or nothing when none fits the field.
   */
  over(value: string, maxLength?: number, unique = false): string | undefined {
    const number = this.inTheRange.numberAlone(moved(value), maxLength, unique);
    if (number !== null) return number;
    const national = unique && /\p{L}/u.test(value) ? '' : nationalNumberOf(value);
    return numberWithin(numberOfNoOne(national || value, this.key), maxLength) || undefined;
  }

  /** The number written in a text for one its record does not hold: that of the field that holds it. */
  inAText(value: string): string {
    return (
      this.inTheRange.inAText(moved(value)) ??
      numberOfNoOne(nationalNumberOf(value) || value, this.key)
    );
  }

  /**
   * One number for each a text holds, `06 12 34 56 78 / 01 23 45 67 89`, and
   * nothing else of it, as many as the field takes.
   *
   * @returns The numbers, or nothing when the text holds none, or when none
   *   fits the field.
   */
  overEach(text: string, maxLength?: number): string | undefined {
    const numbers = numbersOf(text);
    if (numbers.length < 2)
      return numbers.length === 0 ? undefined : this.over(numbers[0], maxLength);
    const list = eachNumber(text, (number) => this.over(number) ?? '', { maxLength });
    return list === '' ? undefined : list;
  }

  /**
   * The number of the range that stands for `drawn`, one no country gives, in
   * the layout of `value`: what is tried where the org refuses `drawn`, for a
   * rule that takes the numbers of its own country alone. One of ten thousand,
   * which two records may then share rather than hold none.
   */
  static ofTheRange(value: string, drawn: string): string | undefined {
    if (!isNumberOfNoOne(drawn)) return undefined;
    const fictional = inTheRangeOfFiction(drawn);
    return inLayoutOf(value, fictional) ?? fictional;
  }
}

/**
 * The number one of the range is drawn from: the one read. One that reaches
 * nobody already, as an earlier masking or a Sync leaves it, comes back from
 * the draw as it is, which would read as a record left unmasked: it is drawn
 * from the same number moved out of the range.
 */
function moved(value: string): string {
  if (!reachesNobody(value)) return value;
  return isFictionalNumber(value)
    ? value.replace(/\d(?=(?:\D*\d){8}\D*$)/, '1')
    : value.replace(/\d/, '1');
}
