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
 */

/** The `Status` of an email still a draft, the only one whose fields a user may change. */
export const EMAIL_DRAFT_STATUS = '5';

/** Per object, lower-cased: what its records that never change are told by, for an org to count them. */
const NEVER_CHANGED: Readonly<Record<string, { condition?: string }>> = {
  emailmessage: { condition: `Status != '${EMAIL_DRAFT_STATUS}'` },
  emailmessagerelation: {},
};

/** Whether Salesforce lets no one change records of an object, whatever its describe says. */
export function isNeverChanged(objectApiName: string): boolean {
  return Object.hasOwn(NEVER_CHANGED, objectApiName.toLowerCase());
}
