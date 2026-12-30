/**
 * A record's own name in its texts, where no run gives the names of its other
 * records: read as the names of a run are (`RunNames`), its first and its
 * last name together, in either order, whatever the case and the accents, and
 * each alone where it says its person, one that a field holds whole among
 * them: the web name of a case, "J. Young-Durand" of Jean Young-Durand.
 *
 * Each of a record's values is looked for by itself, as its field writes it:
 * "remi lefevre", typed without a capital nor an accent, kept both names of
 * Rémi Lefèvre in the description of his own record, and "will muller" the
 * last name of Will Müller.
 *
 * Pure: values and a text in, what stands there out.
 */

import { namesSomeoneWhole } from './everyPersonalField.js';
import { isFirstNameField, isLastNameField } from './firstNameFields.js';
import { RunNames, type NamesOfARun } from './runNames.js';
import { asRedactReadIt, namesReadIn, type KnownValue, type NamesAround } from './textRedaction.js';

/** The id the record stands under, of the length of one: whom its texts are about. */
const ITS_ID = 'the-own-record!';

const isFirst = ({ field }: KnownValue): boolean => field !== undefined && isFirstNameField(field);
const isLast = ({ field }: KnownValue): boolean => field !== undefined && isLastNameField(field);
const isWhole = (value: KnownValue): boolean =>
  value.whole === true ||
  (value.field !== undefined && !isLast(value) && namesSomeoneWhole('', value.field));

/**
 * The names a record's texts are read for besides each of its values: its
 * own; undefined where its values hold no first and last name.
 *
 * @param values - The record's values, each with the field it came from.
 */
export function ownNamesOf(values: readonly KnownValue[]): NamesAround | undefined {
  const names = namesHeldBy(values);
  return names.empty ? undefined : names.around({ Id: ITS_ID });
}

/** The names a record's values hold, as those of a run are, under {@link ITS_ID}. */
function namesHeldBy(values: readonly KnownValue[]): RunNames {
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
  return names;
}

/** What a text is read for where the run holds the name of no one: companies alone. */
type CompaniesAlone = NamesAround & { withoutItsOwn: true };

/** Whether the names around a record are those of companies alone, its own to be looked for beside them. */
export const isOfCompaniesAlone = (names: NamesAround): names is CompaniesAlone =>
  names.withoutItsOwn === true;

/**
 * The names a record's texts are read for: its own ({@link ownNamesOf}), and
 * those around it, on one reading of each text, a name both hold being the
 * record's own.
 */
export function withOwnNames(
  values: readonly KnownValue[],
  around: NamesOfARun | CompaniesAlone | undefined,
): NamesAround | undefined {
  if (!around) return ownNamesOf(values);
  const own = namesHeldBy(values);
  if (own.empty) return around;
  return 'readWith' in around
    ? around.readWith(own, ITS_ID)
    : { ...own.around({ Id: ITS_ID }), companies: around.companies };
}

/**
 * The values of the record that make a name a redacted text still holds, as
 * {@link ownNamesOf} finds it. What the record's values became is set aside
 * first, as for the values looked for one by one (`knownValuesLeftIn`); and
 * the text is read as redact reads it ({@link namesReadIn}), which leaves the
 * last name alone a link holds: "www.dupont-plomberie.example", on the case of
 * Jean Dupont.
 *
 * @param encoded - Whether it is read as `RedactionOptions.encoded` says.
 * @returns The first and last names, and the names whole, of which one is left; as given.
 */
export function ownNamesLeftIn<V extends KnownValue>(
  text: string,
  values: readonly V[],
  encoded = false,
): V[] {
  const rest = asRedactReadIt(text, values, values, encoded);
  const whole = asRedactReadIt(text, values, [], encoded);
  const areLeft = (some: readonly V[]): boolean => {
    const names = ownNamesOf(some);
    if (!names) return false;
    const isIn = (read: string, isAlone: boolean): boolean =>
      namesReadIn(read, names, encoded).some(
        ({ alone, last, beside }) => !alone && !beside && (last !== undefined) === isAlone,
      );
    // A last name alone is one by what stands beside it: "Mme Ashfield long
    // call" says no Mme Long once the name it was given is out of it.
    return isIn(rest, false) || (isIn(rest, true) && isIn(whole, true));
  };
  const parts = values.filter((value) => isFirst(value) || isLast(value));
  return [
    ...(areLeft(parts) ? parts : []),
    ...values.filter((value) => isWhole(value) && areLeft([value])),
  ];
}
