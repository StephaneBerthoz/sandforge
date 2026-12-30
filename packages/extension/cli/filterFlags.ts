/**
 * The value of a flag as a refusal repeats it: whole, or a filter without the
 * values it compares with (`filterWords.ts`). A line mistyped is refused in the
 * log of a job as in a terminal, and `--where "LastName = 'Quorvath'"` with no
 * object in front named the person there.
 */

import { filterInWords } from '@sandforge/shared';

/** The flags whose value is a SOQL condition, or a query that holds one. */
const TAKES_A_FILTER: ReadonlySet<string> = new Set([
  '--where',
  '--filter',
  '--fit-where',
  '--query',
]);

/** The object a condition is given for, before it: `Account=Name = 'Acme'`, `Account:Name = 'Acme'`. */
const FOR_AN_OBJECT = /^([\w-]*[=:])([^]*)$/;

/** An object or a field alone: what is left of a condition the shell cut, or one that was forgotten. */
const NAME_ALONE = /^\w+$/;

/**
 * `value` as a refusal of `flag` repeats it.
 *
 * @param flag - The flag it was given under, as it is typed.
 */
export function valueShown(flag: string, value: string): string {
  if (!TAKES_A_FILTER.has(flag) || NAME_ALONE.test(value)) return value;
  const [, object = '', condition = value] = FOR_AN_OBJECT.exec(value) ?? [];
  return object + filterInWords(condition);
}
