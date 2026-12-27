/**
 * Which field a unique index's refusal is on, read from the message the
 * platform gives in any language: what tells whose value a row was refused
 * for, and so whether the record the refusal names is the row's own.
 */

import { ALREADY_EXISTS_ERROR } from '@sandforge/shared';

/** A field's API name, as a refusal quotes it: nothing a pattern would read otherwise. */
const API_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;

/** What a unique index's own refusal opens with, as `formatSaveError` writes it. */
const OWN_REFUSAL = `${ALREADY_EXISTS_ERROR}: `;

/**
 * What a unique index's refusal says, in any language: words up to a colon,
 * the fields it is on or `<unknown>`, words again, and the fields it lists.
 */
const UNIQUE_REFUSAL =
  /^[^:：]*[:：]\s*(<[^>]*>|[A-Za-z]\w*(?:\s*,\s*[A-Za-z]\w*)*)[^]*?(\[[^\]]*\])?$/;

/**
 * Whether one of `refusals` names `field`: by the fields it lists, or by the
 * API name its message quotes. Read where the sentence names its fields: a
 * field named `Value` was read in "duplicates value on record". A sentence of
 * another shape is read whole, and so is one a trigger or a flow relays, which
 * opens with words of its own, and colons: read so, the field was missed, and
 * the row linked to another person's record.
 */
export function namesTheField(refusals: readonly string[], field: string): boolean {
  if (!API_NAME.test(field)) return false;
  const named = new RegExp(`(?<![A-Za-z0-9_])${field}(?![A-Za-z0-9_])`, 'i');
  return refusals.some((error) => {
    const own = error.startsWith(OWN_REFUSAL) ? error.slice(OWN_REFUSAL.length) : '';
    const [, on, listed = ''] = UNIQUE_REFUSAL.exec(own) ?? [];
    return named.test(on === undefined ? error : `${on} ${listed}`);
  });
}

/** Of `fields`, those a unique index's refusal names: see {@link namesTheField}. */
export function uniqueFieldsNamed(errors: readonly string[], fields: Iterable<string>): string[] {
  const refusals = errors.filter((error) => error.includes(ALREADY_EXISTS_ERROR));
  return [...fields].filter((field) => namesTheField(refusals, field));
}

/**
 * The one field of `fields` a unique index's message, without its code,
 * quotes by its API name, as the writer reads one that lists none; undefined
 * when it quotes none of them, or more than one.
 */
export function fieldQuotedIn(message: string, fields: Iterable<string>): string | undefined {
  const quoted = [...fields].filter((field) => namesTheField([OWN_REFUSAL + message], field));
  return quoted.length === 1 ? quoted[0] : undefined;
}
