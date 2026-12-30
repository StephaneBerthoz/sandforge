/**
 * What is said of the objects of an org a masking of everything recognized
 * leaves as they are (`otherPersonalObjects.ts`): before it, and as it ends.
 * Names of objects and the org's figures of their records: never a value.
 */

import type { AutomaticMaskingPlan, MaskingTiedObject } from '@sandforge/shared';
import { TIED_PAST_BOUND } from '@sandforge/shared';

import { emailsWay } from './tiedWords.js';

/** What masks one of them, for whoever reads it: one object a run, on the command line alone. */
const ONE_BY_ONE =
  'sandforge dataops anonymize --org <alias> --object <ApiName> --anonymize-everything';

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
  { onPage, tied = [] }: { onPage: boolean; tied?: readonly MaskingTiedObject[] | undefined },
): string[] {
  if (plan === undefined) return [];
  const saidBeside = new Set(tied.map((one) => one.objectApiName.toLowerCase()));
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
      `${onPage ? 'From the command line, one of them is' : 'One of them is'} masked by ` +
        `${ONE_BY_ONE}. Read first the fields its dry run lists: a package may keep its ` +
        'settings in a long text',
    );
  }
  if (others.some((one) => one.neverChanged)) words.push(emailsWay(onPage));
  if (plan.otherObjectsUnread !== undefined) {
    words.push(
      'The other objects of this org that hold personal fields were not looked for ' +
        `(${plan.otherObjectsUnread === TIED_PAST_BOUND ? 'the requests this run was given are kept for the masking' : plan.otherObjectsUnread}): ` +
        'none of them is masked',
    );
  }
  return words;
}

/** The same as a run says it once it ended, begun with a space; empty where there is none. */
export function otherObjectsSentence(
  plan: AutomaticMaskingPlan | undefined,
  options: { onPage: boolean; tied?: readonly MaskingTiedObject[] | undefined },
): string {
  return otherObjectsWords(plan, options)
    .map((sentence) => ` ${sentence}.`)
    .join('');
}
