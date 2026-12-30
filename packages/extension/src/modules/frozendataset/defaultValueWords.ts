/** What a default a load asks for is to hold, in the words of its refusal, and what it writes of one. */

import { asListed } from '../../core/common/listedSpelling.js';
import type { MissingRequiredField } from './loadTypes.js';

/** The most active values of a picklist a gap names. */
const VALUES_NAMED = 5;

/**
 * What a default declared for a required field must hold, as its gap says
 * it, from the type the target's describe gives the field: a date for an
 * opportunity's close date, a number for a price, one of its values for a
 * picklist. Said "a value", a configuration took a text for a date, which
 * the target refuses.
 */
export function defaultValueWords(
  missing: Pick<MissingRequiredField, 'fieldType' | 'activeValues'>,
): string {
  switch (missing.fieldType) {
    case 'date':
      return 'a date, as "2026-12-31",';
    case 'datetime':
      return 'a date and time, as "2026-12-31T09:00:00Z",';
    case 'time':
      return 'a time, as "09:00:00.000Z",';
    case 'double':
    case 'currency':
    case 'percent':
      return 'a number';
    case 'int':
    case 'long':
      return 'a whole number';
    case 'boolean':
      return 'true or false';
    case 'picklist':
    case 'multipicklist': {
      const values = missing.activeValues ?? [];
      if (values.length === 0) return 'one of its values';
      const named = values.slice(0, VALUES_NAMED).join(', ');
      return `one of its active values (${named}${values.length > VALUES_NAMED ? ', …' : ''})`;
    }
    case 'email':
      return 'an email address';
    case 'string':
    case 'textarea':
    case 'phone':
    case 'url':
    case 'encryptedstring':
    case 'combobox':
      return 'a string';
    default:
      return 'a value';
  }
}

/**
 * The default declared for a field, as the target's list spells it when it
 * holds it in another case: any other as it is declared.
 */
export function defaultAsListed(
  declared: unknown,
  { activeValues }: Pick<MissingRequiredField, 'activeValues'>,
): unknown {
  return typeof declared === 'string' && activeValues
    ? (asListed(declared, new Set(activeValues)) ?? declared)
    : declared;
}
