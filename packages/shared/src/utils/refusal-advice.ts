/**
 * What to do about a refusal whose code says something else than what
 * happened, for the command line, which prints the org's words and nothing
 * under them.
 *
 * The panel words every refusal in the interface language (`error-hints.ts`);
 * a command prints the org's own, in English beside its other lines. Under
 * most codes those words are enough to go on. Under these they send the
 * reader the wrong way: an invalid cross reference that is no lost record, a
 * restricted picklist that is the org's currencies, a locked record that no
 * approval locks.
 *
 * Read by the same patterns as the panel's hints, so that both say the same
 * of one refusal.
 */

/** How the org refuses a contact sent with a person account: Salesforce writes that one's itself. */
export const PERSON_CONTACT_SENT = /\bselect a person account\b/i;

/** How the org refuses the relation of a contact that has no account there, which it calls private. */
export const PRIVATE_CONTACT_RELATED = /\bassociate a private contact with an account\b/i;

/** How the org refuses a record in a currency it does not hold active. */
export const CURRENCY_NOT_ACTIVE = /\binvalid currency code\b/i;

/**
 * How the org refuses to delete an activated order, or to add or remove its
 * products: under ENTITY_IS_LOCKED, the code of a record an approval locks, or
 * another one according to the call.
 */
export const ACTIVATED_ORDER = /\bmodify (?:an )?activated (?:or superseded )?order\b/i;

/** How the org refuses a change of what an activated contract holds. */
export const ACTIVATED_CONTRACT = /\bactivated contract\b/i;

const ADVICE: ReadonlyArray<{ match: RegExp; says: string }> = [
  {
    match: PERSON_CONTACT_SENT,
    says:
      'the account it names is a person account there, whose contact Salesforce writes itself. ' +
      "If this is that person's own contact, leave it out and change the account; a run does so by " +
      'itself when the user it reads the source as can read the IsPersonAccount field of contacts. ' +
      'If it is another person, point it to a business account or leave its account empty',
  },
  {
    // The org's own words alone: a run that held the relation back says why, and what to do, itself.
    match: new RegExp(`^(?!Not written\\b).*${PRIVATE_CONTACT_RELATED.source}`, 'is'),
    says:
      'the contact it relates has no account there, a private contact, and Salesforce relates ' +
      'such a contact to no account. Give the contact an account there first, adding that account ' +
      'to the run if it was left out, then run again, or leave the relation out',
  },
  {
    match: CURRENCY_NOT_ACTIVE,
    says:
      'the org does not hold that currency active. Activate it there: Setup > Company Settings > ' +
      'Manage Currencies, adding it first if it is not listed, then run again',
  },
  {
    match: ACTIVATED_ORDER,
    says:
      'the order is activated, and no approval holds it: until it is back in Draft, the org ' +
      'neither deletes it nor adds or removes its products. The note on the order says why it was ' +
      'not set back to Draft, when the org gave a reason. Settle that, or set the order back to ' +
      'Draft there, then run again',
  },
  {
    match: ACTIVATED_CONTRACT,
    says:
      'the contract is activated, and no approval holds it: it keeps what it holds, and never ' +
      'goes back to Draft. To take it out, delete it as it stands, with a user allowed to delete ' +
      'activated contracts: what it holds is deleted with it',
  },
];

/**
 * What to do about the refusals of an object, each said once however many
 * records met it: none for those whose own words are enough.
 *
 * @param errors - The refusals, in the org's words.
 */
export function refusalAdviceLines(errors: readonly string[]): string[] {
  return ADVICE.filter(({ match }) => errors.some((error) => match.test(error))).map(
    ({ says }) => `what to do: ${says}.`,
  );
}
