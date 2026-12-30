/**
 * The texts of one line a masking of everything recognized reads in place, as
 * a copy in the mode `everything` reads its own (`shortTextsOf`): the name of
 * an opportunity, of a visit, the next step of a deal, a place typed on an
 * event. No rule named them, and each kept the name of the person its record
 * is tied to — "Visite de Cordelia Fairbourne" — beside a long text and a
 * contact that no longer did.
 *
 * Each takes a Redact rule of its own, listed with the others before the run,
 * and is read by what a copy reads a short text by (`redactShortText`): what
 * proves to be personal data is replaced where it stands, and an order number,
 * a product's reference or a code stays. A run writes only the records where
 * something was found. What a task, an event, a case or an email is about is
 * read as the long text below it is ({@link saysWhatItIsAbout}).
 *
 * One a write finds records by, an External ID or a field the org holds
 * unique, is left as it is and named ({@link TextsOfOneLine.keys}): the verification of
 * the masking looks there as in every other text. An encrypted one the user
 * reads masked is left and named too ({@link TextsOfOneLine.readMasked}): the
 * mask says nothing of what it holds, and a rule on it had the whole run
 * refused, as the values it writes over could not be kept.
 *
 * A person account holds its contact's fields. One whose contact's field a
 * rule names, or that the detector names under the contact's name, goes by
 * that (`personAccountMasking`): read as a text here, the field a contact's
 * rule makes up whole would have kept what no text proves.
 */

import { ACCOUNT, CONTACT, isPersonAccountField } from '../../core/common/platformRecords.js';
import type { DescribedField } from './DataQualityScanner.js';
import {
  isAddressPartNamed,
  NAMED_BY_A_RULE,
  saysWhatItIsAbout,
  shortTextsOf,
} from './everyPersonalField.js';
import { contactFieldHeldIn } from './personAccountMasking.js';
import type { PersonalDataField } from './personalDataFields.js';

/** What the inventory of a masking of everything lists a text of one line under. */
export const ONE_LINE_PATTERN = 'one_line_text';

/** The texts of one line of an object that a masking of everything reads, and those it leaves. */
export interface TextsOfOneLine {
  read: PersonalDataField[];
  /** Those a write finds records by, left as they are. */
  keys: string[];
  /** Those the org encrypts and shows the user masked, left as they are. */
  readMasked: string[];
}

/**
 * The texts of one line of an object an update may write, that nothing names.
 *
 * @param objectApiName - The object.
 * @param fields - Its described fields.
 * @param named - The fields named already, which go by their own rule.
 * @param asContact - What the detector names of a contact's fields.
 * @param masked - The encrypted fields the user reads masked.
 */
export function textsOfOneLine(
  objectApiName: string,
  fields: readonly DescribedField[],
  named: readonly string[],
  asContact: (fields: readonly DescribedField[]) => ReadonlyArray<{ field: { name: string } }>,
  masked: readonly string[] = [],
): TextsOfOneLine {
  const written = fields.filter((field) => field.updateable === true);
  const all = shortTextsOf(
    objectApiName,
    written.map((field) => ({ ...field, externalId: false, unique: false })),
    named,
  );
  const read = new Set(shortTextsOf(objectApiName, written, named).map(({ name }) => name));
  const ofAContact = new Map(
    objectApiName.toLowerCase() === ACCOUNT.toLowerCase()
      ? all.flatMap((field): Array<[string, DescribedField]> => {
          const name = isPersonAccountField(field.name)
            ? contactFieldHeldIn(field.name)
            : undefined;
          return name === undefined ? [] : [[name, field]];
        })
      : [],
  );
  const byTheContact = new Set(
    ofAContact.size === 0
      ? []
      : asContact([...ofAContact].map(([name, field]) => ({ ...field, name }))).map(
          ({ field }) => ofAContact.get(field.name)?.name,
        ),
  );
  const behindMask = new Set(masked);
  const readMasked = all.filter(({ name }) => behindMask.has(name)).map(({ name }) => name);
  return {
    read: all
      .filter(({ name }) => read.has(name) && !byTheContact.has(name) && !behindMask.has(name))
      .map((field) => ({
        field,
        classification: 'PII',
        detectedBy: 'name',
        pattern: ONE_LINE_PATTERN,
      })),
    keys: all
      .filter(({ name }) => !read.has(name) && !behindMask.has(name))
      .map(({ name }) => name),
    readMasked,
  };
}

/**
 * The rules on texts of one line but those on a field of a person account
 * whose contact's field a rule names: that rule applies to both.
 */
export function withoutThoseOfAContact<R extends { fieldPattern: string }>(
  rules: readonly R[],
  ofOneLine: ReadonlySet<R>,
): R[] {
  const patterns = new Set(
    rules.filter((rule) => !ofOneLine.has(rule)).map((rule) => rule.fieldPattern.toLowerCase()),
  );
  return rules.filter((rule) => {
    const [objectApiName, field = ''] = rule.fieldPattern.split('.');
    if (!ofOneLine.has(rule) || objectApiName.toLowerCase() !== ACCOUNT.toLowerCase()) return true;
    const held = isPersonAccountField(field) ? contactFieldHeldIn(field) : undefined;
    return held === undefined || !patterns.has(`${CONTACT}.${held}`.toLowerCase());
  });
}

/** Types a text of one line is written in, as a describe says them. */
const ONE_LINE_TYPES: ReadonlySet<string> = new Set(['string', 'combobox', 'encryptedstring']);

/** Whether a field of the type, in lower case, holds a text of one line. */
export function isOneLine(type: string): boolean {
  return ONE_LINE_TYPES.has(type);
}

/**
 * Whether a Redact rule of a masking of everything reads its field as a text
 * of one line, and not as the long text a subject is read as.
 */
export function readsAsOneLine(rule: {
  objectApiName: string;
  fieldApiName: string;
  takes?: { type?: string };
}): boolean {
  const type = rule.takes?.type?.toLowerCase();
  return (
    type !== undefined &&
    isOneLine(type) &&
    !saysWhatItIsAbout(rule.objectApiName, { name: rule.fieldApiName, type })
  );
}

/**
 * Whether a value of the record's field is looked for in its texts of one
 * line: no part of its address, as a copy leaves them. The city "Nice" took
 * "Nice to meet you" for the record's.
 */
export function isLookedForInOneLine(fieldApiName: string | undefined): boolean {
  return fieldApiName === undefined || !isAddressPartNamed(fieldApiName, 'string', NAMED_BY_A_RULE);
}
