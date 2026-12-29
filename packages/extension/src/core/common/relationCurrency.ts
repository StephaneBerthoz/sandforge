/**
 * The currency the platform makes the relation of a contact with its account
 * in, for a run that says what it would do before it writes.
 *
 * In an org that holds several currencies every record has one, the relation
 * the platform makes included. It is that of the user who writes the contact,
 * and not the contact's: on a real org, the relations of six contacts in
 * euros and in pounds, with accounts in the same, were all in the dollars of
 * the user who had written them. `User.DefaultCurrencyIsoCode` holds it, "the
 * user's default currency setting for new records" (Object Reference).
 *
 * Not read, a simulation counted the currency of every relation it links
 * among the fields an update would give, and the run, which reads the
 * relation once it is made, gave it to none.
 */

import { CURRENCY_FIELD } from './recordCurrencies.js';
import { sanitizeSoqlValue } from './soqlValidator.js';

/** What a simulation asks the target, for the currency of the relations a run would link. */
export interface RelationCurrencyAsked {
  /** The fields an update may give the relations: with no currency among them, nothing is asked. */
  readonly fields: readonly string[];
  /** The id of the user the run writes as. */
  readonly runningUser?: () => Promise<string | undefined>;
  readonly query?: (soql: string) => Promise<ReadonlyArray<Record<string, unknown>>>;
}

/**
 * The currency the platform makes a new relation in, or nothing when none is
 * to give, or when the target does not say who writes or in which: the
 * simulation then counts none of its currencies as one an update gives, the
 * relation being made with one.
 */
export async function currencyOfNewRelations(
  asked: RelationCurrencyAsked,
): Promise<string | undefined> {
  const { fields, runningUser, query } = asked;
  if (!fields.includes(CURRENCY_FIELD) || !runningUser || !query) return undefined;
  try {
    const user = await runningUser();
    if (!user) return undefined;
    const [read] = await query(
      `SELECT DefaultCurrencyIsoCode FROM User WHERE Id = '${sanitizeSoqlValue(user)}'`,
    );
    const code = read?.['DefaultCurrencyIsoCode'];
    return typeof code === 'string' && code !== '' ? code : undefined;
  } catch {
    // The run reads each relation once it is made, whatever this answers.
    return undefined;
  }
}

/**
 * Whether the platform makes a relation with this value of a field: active,
 * and in the currency of the user who writes its contact, which holds one
 * whatever it is where `currency` is not known.
 */
export function madeWithIt(field: string, value: unknown, currency: string | undefined): boolean {
  if (field === 'IsActive') return value === true;
  return field === CURRENCY_FIELD && (currency === undefined || value === currency);
}
