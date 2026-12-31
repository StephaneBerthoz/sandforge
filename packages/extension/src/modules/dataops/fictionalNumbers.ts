/**
 * The fictional numbers a run writes over those it reads, drawn as a clone
 * draws them (`ContactPointNeutralizer`): in the range the French regulator
 * keeps for fiction, in the layout of the number each replaces, the same for
 * the same number throughout the run, and never one for two while the range
 * lasts. What a masking in place and an Autopilot run write in a phone field,
 * and what a masking writes again where the org refused a number.
 */

import { createHmac } from 'node:crypto';

import { eachNumber, numbersOf } from '../../core/common/contactPointLists.js';
import {
  ContactPointNeutralizer,
  isFictionalNumber,
} from '../forge/stages/ContactPointNeutralizer.js';

/**
 * The fictional numbers of a run, the same for the same number, drawn with a
 * key of their own derived from the run's. The range holds ten thousand of
 * them, and a run masks more contacts than that: once each is given, the range
 * is gone through again, so that two records may hold one number rather than
 * none, which a rule may refuse.
 */
export class FictionalNumbers {
  /** One per time the range is gone through. */
  private readonly rounds: ContactPointNeutralizer[] = [];

  constructor(private readonly key: string) {}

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
    for (const round of this.rounds) {
      const number = drawnIn(round, value, maxLength, unique);
      if (number !== null) return number;
    }
    const round = new ContactPointNeutralizer(
      createHmac('sha256', this.key)
        .update(`fictional numbers ${this.rounds.length}`)
        .digest('hex'),
    );
    const number = drawnIn(round, value, maxLength, unique);
    if (number === null) return undefined;
    this.rounds.push(round);
    return number;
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
}

/**
 * A number drawn for `value`. One of the range already, as an earlier masking
 * leaves it, comes back from the draw as it is, which would read as a record
 * left unmasked: it is taken, then another is drawn, from the same number
 * moved out of the range by its ninth digit from the end.
 */
function drawnIn(
  round: ContactPointNeutralizer,
  value: string,
  maxLength: number | undefined,
  unique: boolean,
): string | null {
  const itself = round.numberAlone(value, maxLength, unique);
  if (!isFictionalNumber(value)) return itself;
  const moved = value.replace(/\d(?=(?:\D*\d){8}\D*$)/, '1');
  return round.numberAlone(moved, maxLength, unique);
}
