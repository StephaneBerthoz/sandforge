/**
 * The lookups Salesforce takes at an insert whatever they name.
 *
 * It checks those of most objects, and refuses the row that names a record it
 * does not hold (`INVALID_CROSS_REFERENCE_KEY`). Not the task of an email: a
 * case's email sent with the id of another org's task goes in and keeps it, a
 * field no update may change. Nobody can then delete that email, nor the case,
 * the contact or the account it hangs from: each delete answers
 * `UNKNOWN_EXCEPTION`, whoever asks and however.
 *
 * So these go only once the target said it holds the record they name. The
 * other lookups of an email are held to the same: none can be changed once it
 * is sent, and what the target makes of one that names nothing is not known.
 * Its case is not among them: the target checks that one, and an email without
 * it hangs from nothing.
 */

const EMAIL = 'emailmessage';
/** The lookup of an email at its case, which the target checks. */
const ITS_CASE = 'parentid';

/**
 * The lookups of an email Salesforce describes, its case aside: what goes only
 * at a record known to be held, where no describe says which fields are
 * lookups.
 */
export const EMAIL_LOOKUPS_HELD_ONLY = [
  'ActivityId',
  'RelatedToId',
  'ReplyToEmailMessageId',
  'EmailTemplateId',
] as const;

/** Whether the target takes a record of `objectApiName` with lookups that name nothing it holds. */
export function takesLookupsUnchecked(objectApiName: string): boolean {
  return objectApiName.toLowerCase() === EMAIL;
}

/** Whether `field`, a lookup of `objectApiName`, goes only when the target is known to hold what it names. */
export function leftOutUnlessHeld(objectApiName: string, field: string): boolean {
  return takesLookupsUnchecked(objectApiName) && field.toLowerCase() !== ITS_CASE;
}
