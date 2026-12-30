/**
 * The made-up number each person of a run was given in place of theirs, for
 * the case they opened: a web form keeps the number they typed beside their
 * name (`SuppliedPhone`), often in another layout than their contact's,
 * "01 23 45 67 81" for "+33 1 23 45 67 81". Drawn from what each field holds,
 * or for each record, the case gave them another number than their contact.
 *
 * A number is known by its last eight digits and what stands before them, as a
 * text is read for one. Pure, and held in memory for the time of the run.
 */

import { isItsPrefix, phonesOf } from './textRedaction.js';

/** The objects a number is someone's on, a contact's own before that of the account it hangs from. */
const OF_A_PERSON: ReadonlySet<string> = new Set(['Contact', 'Lead']);
const OF_AN_ACCOUNT = 'Account';

/** The most numbers a run keeps: under 50 MB. */
const MOST_KEPT = 200_000;

interface Given {
  /** What stood before its last eight digits. */
  prefix: string;
  /** Whether it was written with its country, after a plus. */
  plus: boolean;
  made: string;
  ofAPerson: boolean;
}

/** Whether a field holds the number whoever opened a case gave, on a web form. */
export function isNumberOfASender(fieldName: string): boolean {
  return fieldName.toLowerCase() === 'suppliedphone';
}

/** The one number a value holds; undefined where it holds none, or several. */
function numberOf(held: unknown): { key: string; prefix: string; plus: boolean } | undefined {
  if (typeof held !== 'string') return undefined;
  const [number, another] = phonesOf(held);
  if (number === undefined || another !== undefined) return undefined;
  return { ...number, plus: held.trim().startsWith('+') };
}

/** The numbers a run made up for the people it copies: see the module's comment. */
export class NumbersOfPeople {
  private readonly given = new Map<string, Given>();

  /**
   * Note what a run writes for a number of someone's own record; nothing for
   * another object's, nor for one emptied.
   */
  note(objectApiName: string, held: unknown, made: unknown): void {
    const ofAPerson = OF_A_PERSON.has(objectApiName);
    if (!ofAPerson && objectApiName !== OF_AN_ACCOUNT) return;
    if (typeof made !== 'string' || made === '') return;
    const number = numberOf(held);
    if (number === undefined) return;
    const { key, ...rest } = number;
    const before = this.given.get(key);
    if (before ? before.ofAPerson || !ofAPerson : this.given.size >= MOST_KEPT) return;
    this.given.set(key, { ...rest, made, ofAPerson });
  }

  /** What the run wrote for a number on the record of whoever has it; undefined for one it did not meet there. */
  of(held: unknown): string | undefined {
    const number = numberOf(held);
    const known = number && this.given.get(number.key);
    if (!number || !known) return undefined;
    return isItsPrefix(number.prefix, known.prefix, number.plus) ||
      isItsPrefix(known.prefix, number.prefix, known.plus)
      ? known.made
      : undefined;
  }
}
