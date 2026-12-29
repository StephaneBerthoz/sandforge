/**
 * A record's own name in its texts, where no run gives the names of its other
 * records: read as the names of a run are (`RunNames`), its first and its
 * last name together, in either order, whatever the case and the accents, and
 * each alone where it says its person.
 *
 * Each of a record's values is looked for by itself, as its field writes it:
 * "remi lefevre", typed without a capital nor an accent, kept both names of
 * Rémi Lefèvre in the description of his own record, and "will muller" the
 * last name of Will Müller.
 *
 * Pure: values and a text in, what stands there out.
 */

import { namesSomeoneWhole } from './everyPersonalField.js';
import { isFirstNameField } from './firstNameFields.js';
import { RunNames } from './runNames.js';
import { withoutPseudonyms, type KnownValue, type NamesAround } from './textRedaction.js';

/** The id the record stands under, of the length of one: whom its texts are about. */
const ITS_ID = 'the-own-record!';

/** The words of a field's API name that say it holds a last name: `LastName`, `Nachname__c`, `Nom_c`. */
const LAST_NAME =
  /^(?:\w+?__)?(?:last_?name|sur_?name|family_?name|nachname|nom|achternaam|apellidos?|sobrenome)(?:__p?c)?$/i;

const isFirst = ({ field }: KnownValue): boolean => field !== undefined && isFirstNameField(field);
const isLast = ({ field }: KnownValue): boolean => field !== undefined && LAST_NAME.test(field);
const isWhole = (value: KnownValue): boolean =>
  value.field !== undefined && !isLast(value) && namesSomeoneWhole('', value.field);

/**
 * The names a record's texts are read for besides each of its values: its
 * own; undefined where its values hold no first and last name.
 *
 * @param values - The record's values, each with the field it came from.
 */
export function ownNamesOf(values: readonly KnownValue[]): NamesAround | undefined {
  const names = new RunNames();
  const lasts = values.filter(isLast);
  for (const first of lasts.length > 0 ? values.filter(isFirst) : []) {
    for (const last of lasts) {
      names.addPerson({ id: ITS_ID, first: first.original, last: last.original }, () => ({
        first: first.masked,
        last: last.masked,
      }));
    }
  }
  for (const { original, masked } of values.filter(isWhole)) {
    names.addWhole(ITS_ID, original, () => masked);
  }
  return names.empty ? undefined : names.around({ Id: ITS_ID });
}

/**
 * The values of the record that make a name a redacted text still holds, as
 * {@link ownNamesOf} finds it. What the record's values became is set aside
 * first, as for the values looked for one by one (`knownValuesLeftIn`).
 *
 * @returns The first and last names, and the names whole, of which one is left; as given.
 */
export function ownNamesLeftIn<V extends KnownValue>(text: string, values: readonly V[]): V[] {
  const rest = withoutPseudonyms(text, values);
  const areLeft = (some: readonly V[]): boolean => {
    const names = ownNamesOf(some);
    if (!names) return false;
    const isIn = (read: string, isAlone: boolean): boolean =>
      names
        .foundIn(read, [])
        .some(({ alone, last, beside }) => !alone && !beside && (last !== undefined) === isAlone);
    // A last name alone is one by what stands beside it: "Mme Ashfield long
    // call" says no Mme Long once the name it was given is out of it.
    return isIn(rest, false) || (isIn(rest, true) && isIn(text, true));
  };
  const parts = values.filter((value) => isFirst(value) || isLast(value));
  return [
    ...(areLeft(parts) ? parts : []),
    ...values.filter((value) => isWhole(value) && areLeft([value])),
  ];
}
