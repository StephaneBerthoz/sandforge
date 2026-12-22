/**
 * The email addresses and phone numbers of a text that leaves for the model,
 * two ways:
 *
 * - {@link contactPointMasker} makes them reach nobody and keeps their shape:
 *   an address moves to a reserved domain, a number becomes one nobody holds,
 *   the same number the same way within one masker. What a scenario draft
 *   sends of the text the user typed, which the drafted cases quote back.
 * - {@link withoutContactPoints} takes them out: what an error message read
 *   from an org sends. Salesforce quotes record values in its messages, and an
 *   address moved to a reserved domain still carried the person's name before
 *   the `@`.
 *
 * A name, a street or any other value written in free text is not found.
 */

import { EMAIL_ADDRESS, phoneReplacement, reachNobody } from '../seed/AIDataGenerator.js';

/** What stands where an email address was. */
export const EMAIL_STAND_IN = '<email>';

/** What stands where a phone number was. */
export const PHONE_STAND_IN = '<phone>';

/** No text is a phone field of its own: every one is read as free text. */
const NO_PHONE_FIELDS: ReadonlySet<string> = new Set();

/** Rewrites the addresses and numbers of the texts it is given, a number the same way each time. */
export interface ContactPointMasker {
  text(value: string): string;
  /** Every string of a value, keys left as they are. */
  deep<T>(value: T): T;
}

/** A masker of its own: its numbers are drawn from the first again. */
export function contactPointMasker(): ContactPointMasker {
  const replace = phoneReplacement();
  const replaced = new Map<string, string>();
  // The same number in the scenario, a fact and the body that states it is
  // rewritten the same way, so a fact is still the body's word for word.
  const replacement = (written: string): string => {
    const known = replaced.get(written);
    if (known !== undefined) return known;
    const fresh = replace(written);
    replaced.set(written, fresh);
    return fresh;
  };
  const text = (value: string): string => {
    const kept = reachNobody({ text: value }, NO_PHONE_FIELDS, replacement).text;
    return typeof kept === 'string' ? kept : value;
  };
  const deep = (value: unknown): unknown => {
    if (typeof value === 'string') return text(value);
    if (Array.isArray(value)) return value.map(deep);
    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, deep(v)]));
    }
    return value;
  };
  return { text, deep: <T>(value: T): T => deep(value) as T };
}

/**
 * The text with every email address replaced by {@link EMAIL_STAND_IN} and
 * every phone number someone may hold by {@link PHONE_STAND_IN}: the numbers
 * {@link contactPointMasker} finds, read the same way. Two texts that differ
 * only by the address or the number they quote come out the same.
 */
export function withoutContactPoints(text: string): string {
  const addressesOut = text.replace(EMAIL_ADDRESS, EMAIL_STAND_IN);
  const kept = reachNobody({ text: addressesOut }, NO_PHONE_FIELDS, () => PHONE_STAND_IN).text;
  return typeof kept === 'string' ? kept : addressesOut;
}
