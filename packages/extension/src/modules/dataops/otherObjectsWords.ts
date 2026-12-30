/**
 * What is said of the objects of an org a masking of everything recognized
 * leaves as they are (`otherPersonalObjects.ts`): before it, and as it ends.
 * Names of objects and the org's figures of their records: never a value.
 */

import type { AutomaticMaskingPlan, MaskingTiedObject } from '@sandforge/shared';
import { NO_FIGURES, TIED_PAST_BOUND } from '@sandforge/shared';

import { emailsWay, type SaidWhere } from './neverChangedWords.js';
import { isThere } from './tiedWords.js';

/** What masks one of them, for whoever reads it: one object a run, on the command line alone. */
const oneByOne = (alias = '<alias>'): string =>
  `sandforge dataops anonymize --org ${alias} --object <ApiName> --anonymize-everything`;

/** Why they were not looked for, by the code the plan gives: what is not here is in the org's words. */
const WHY_UNREAD: Readonly<Record<string, string>> = {
  [TIED_PAST_BOUND]: 'the requests this run was given are kept for the masking',
  [NO_FIGURES]: 'the org gave no figure of its records',
};

/** Where they are said, and the records tied to those masked that are said beside them. */
type SaidBeside = SaidWhere & { tied?: readonly MaskingTiedObject[] | undefined };

/**
 * What is said of them, a sentence each: which hold records and a personal
 * field, what masks one, and those not looked at. None where the plan names
 * none, as of a run that names its objects or a resume.
 *
 * @param tied - The records tied to those masked, said beside: the emails
 *   among them are not said twice.
 */
export function otherObjectsWords(
  plan: AutomaticMaskingPlan | undefined,
  { tied = [], ...where }: SaidBeside,
): string[] {
  if (plan === undefined) return [];
  const saidBeside = new Set(tied.filter(isThere).map((one) => one.objectApiName.toLowerCase()));
  const others = (plan.otherObjects ?? []).filter(
    (one) => !saidBeside.has(one.objectApiName.toLowerCase()),
  );
  const notRead = plan.otherObjectsNotRead ?? 0;
  const words: string[] = [];
  if (others.length > 0) {
    const named = others.map((one) => `${one.objectApiName} (${one.records})`).join(', ');
    words.push(
      'Not masked: other objects of this org hold records and personal fields, by its own ' +
        `figures: ${named}${notRead > 0 ? `, and ${notRead} other(s) whose fields were not looked at` : ''}`,
    );
  } else if (notRead > 0) {
    words.push(
      `Not masked: ${notRead} other object(s) of this org hold records, and their fields were ` +
        'not looked at',
    );
  }
  if (others.some((one) => !one.neverChanged) || notRead > 0) {
    words.push(
      `${where.onPage ? 'From the command line, one of them is' : 'One of them is'} masked by ` +
        `${oneByOne(where.alias)}. Read first the fields its dry run lists: a package may keep its ` +
        'settings in a long text',
    );
  }
  if (others.some((one) => one.neverChanged)) words.push(emailsWay(where));
  if (plan.users !== undefined) {
    words.push(
      `Not masked either: the ${plan.users} user(s) of this org, whom no masking writes: a ` +
        'made-up Username or Email would keep them out. Their names stay as they are; their ' +
        'addresses hold what a refresh left of them, under .invalid in a copy of production',
    );
  }
  if (plan.otherObjectsUnread !== undefined) {
    words.push(
      'The other objects of this org that hold personal fields were not looked for ' +
        `(${WHY_UNREAD[plan.otherObjectsUnread] ?? plan.otherObjectsUnread}): ` +
        'none of them is masked',
    );
  }
  return words;
}

/** The same as a run says it once it ended, begun with a space; empty where there is none. */
export function otherObjectsSentence(
  plan: AutomaticMaskingPlan | undefined,
  options: SaidBeside,
): string {
  return otherObjectsWords(plan, options)
    .map((sentence) => ` ${sentence}.`)
    .join('');
}
