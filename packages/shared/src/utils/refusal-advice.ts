/**
 * What to do about a refusal whose code says something else than what
 * happened, for the command line, which prints the org's words and nothing
 * under them.
 *
 * The panel words every refusal in the interface language (`error-hints.ts`);
 * a command prints the org's own, in English beside its other lines. Under
 * most codes those words are enough to go on. Under these they send the
 * reader the wrong way: an invalid cross reference that is no lost record, a
 * restricted picklist that is the org's currencies.
 *
 * Read by the same patterns as the panel's hints, so that both say the same
 * of one refusal.
 */

/** How the org refuses a contact sent with a person account: Salesforce writes that one's itself. */
export const PERSON_CONTACT_SENT = /\bselect a person account\b/i;

/** How the org refuses a record in a currency it does not hold active. */
export const CURRENCY_NOT_ACTIVE = /\binvalid currency code\b/i;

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
    match: CURRENCY_NOT_ACTIVE,
    says:
      'the org does not hold that currency active. Activate it there: Setup > Company Settings > ' +
      'Manage Currencies, adding it first if it is not listed, then run again',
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
