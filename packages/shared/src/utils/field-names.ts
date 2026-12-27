/**
 * What a field's API name says of it, read the same by the page and by the
 * extension.
 */

/**
 * A custom field's name: `__c`, a person account's `__pc` — the contact's own
 * field, as its account lists it — or the `__s` of a part of a compound
 * custom field, a location's latitude or an address's city, `__ps` on a person
 * account.
 */
const CUSTOM_FIELD = /__p?[cs]$/i;

/**
 * Whether a field is a custom one, which a deploy brings to an org that lacks
 * it. Any other is a standard field: an org without it lacks the feature that
 * gives it — multiple currencies, person accounts, the object's record types —
 * and no deploy brings that.
 */
export function isCustomFieldName(field: string): boolean {
  return CUSTOM_FIELD.test(field);
}
