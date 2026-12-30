/**
 * The objects whose describe says updateable and whose records Salesforce lets
 * no one change.
 *
 * Of `EmailMessage`, asked of a sandbox: 24 updates of a sent and of received
 * emails, a field at a time, as an administrator, their addresses, their
 * subject and their text among them; 23 answered `INVALID_OPERATION:
 * operation is not allowed`, and the describe says `updateable: true` of each.
 * A draft alone takes one. A masking of the emails said "A real run would go",
 * masked none, and offered a resume that would be refused the same way.
 *
 * `EmailMessageRelation` holds an address of each email beside it, and goes
 * with the email it is of.
 *
 * A record of another object refused under the same code
 * ({@link salesforceNeverTakes}) says nothing of the others of its object: a
 * masking wrote some of them. It is not sent again, and it is said by itself,
 * with the code and its Id (`notAllowedOf` in `maskingTally.ts`).
 */

import type { AnonymizationTemplateRule } from '@sandforge/shared';

import type { SaveErrorDetail } from '../../core/common/existingRecordMatch.js';
import { assertSoqlWhere } from '../../core/common/soqlValidator.js';

/** The `Status` of an email still a draft, the only one whose fields a user may change. */
export const EMAIL_DRAFT_STATUS = '5';

/** Per object, lower-cased: what its records that never change are told by, and the others. */
const NEVER_CHANGED: Readonly<Record<string, { never: string; others: string }>> = {
  emailmessage: {
    never: `Status != '${EMAIL_DRAFT_STATUS}'`,
    others: `Status = '${EMAIL_DRAFT_STATUS}'`,
  },
  emailmessagerelation: { never: 'Id != null', others: 'Id = null' },
};

/** Whether Salesforce lets no one change records of an object, whatever its describe says. */
export function isNeverChanged(objectApiName: string): boolean {
  return Object.hasOwn(NEVER_CHANGED, objectApiName.toLowerCase());
}

/** Whether a rule on the object reaches its drafts alone: an email's, and no other object has some. */
export function masksDraftsAlone(objectApiName: string): boolean {
  return objectApiName.toLowerCase() === 'emailmessage';
}

/** What an erasure in place is told of each record it was asked for that no one may change. */
export const EMAIL_NEVER_CHANGED =
  'Salesforce lets no one change an email sent or received, nor its addresses: delete the ' +
  'email instead.';

/**
 * Whether no one may write over `fields` of a record: an email sent or
 * received, or an address of one, that holds something in one of those. An
 * email whose status the user does not see is left to what the org answers.
 *
 * @param isFilled - Whether a value holds something.
 */
export function keepsItsFields(
  objectApiName: string,
  record: Readonly<Record<string, unknown>>,
  fields: readonly string[],
  isFilled: (value: unknown) => boolean,
): boolean {
  if (!isNeverChanged(objectApiName)) return false;
  if (masksDraftsAlone(objectApiName)) {
    const { Status: status } = record;
    if (typeof status !== 'string' || status === EMAIL_DRAFT_STATUS) return false;
  }
  return fields.some((field) => !/__c$/i.test(field) && isFilled(record[field]));
}

/**
 * What tells apart the records of an object no one changes, for the rules a
 * masking applies to it; undefined where all may be. Of the fields the org
 * added alone, nothing is known: they are sent, and what the org answers read.
 */
export function toldApart(
  objectApiName: string,
  rules: readonly AnonymizationTemplateRule[],
): { never: string; others: string } | undefined {
  const ofThePlatform = rules.some(({ fieldPattern }) => !/__c$/i.test(fieldPattern));
  return ofThePlatform && isNeverChanged(objectApiName)
    ? NEVER_CHANGED[objectApiName.toLowerCase()]
    : undefined;
}

/** Both conditions, the filter kept whole whatever it says. */
function under(filter: string | undefined, condition: string): string {
  return filter === undefined ? condition : `(${assertSoqlWhere(filter)}) AND ${condition}`;
}

/** The condition of the records under a filter no one may change; undefined where there is none to tell. */
export function neverChangedWhere(
  objectApiName: string,
  rules: readonly AnonymizationTemplateRule[],
  filter: string | undefined,
): string | undefined {
  const told = toldApart(objectApiName, rules);
  return told && under(filter, told.never);
}

/** The condition of the others, which a masking writes: the filter itself where every record may change. */
export function onesThatChange(
  objectApiName: string,
  rules: readonly AnonymizationTemplateRule[],
  filter: string | undefined,
): string | undefined {
  const told = toldApart(objectApiName, rules);
  return told ? under(filter, told.others) : filter;
}

/** Whether an error refuses the change itself, whatever its values. */
function refusesAnyChange({ statusCode, message }: SaveErrorDetail): boolean {
  return statusCode === 'INVALID_OPERATION' || /only be updated in the draft state/i.test(message);
}

/**
 * Whether the org refused to have a record changed at all, and not for what
 * was sent, a right or a rule: a resume would be refused the same way. Told by
 * its code, for the org says the words in its user's language.
 */
export function salesforceNeverTakes(errors: readonly SaveErrorDetail[] | undefined): boolean {
  return (errors ?? []).some(refusesAnyChange);
}

/** The codes it was refused under so, as the org gave them. */
export function neverTakenCodes(errors: readonly SaveErrorDetail[]): string[] {
  return errors.filter(refusesAnyChange).map(({ statusCode }) => statusCode);
}
