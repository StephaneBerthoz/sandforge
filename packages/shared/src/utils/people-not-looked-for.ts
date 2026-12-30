import {
  PAST_THE_NAMES_HELD,
  type MaskingPeopleNotRead,
  type MaskingVerification,
} from '../types/maskingVerification.types.js';

/**
 * Whom a verification looked for nowhere, as the command line, the attestation
 * and a run's report say it, a line each: the people the records point at, and
 * the companies of their accounts, whose names could not be read, by how many
 * they are and which records point at them, or by what would have named them;
 * what to do of it; and the users, of a run that kept the same owners. None of
 * a verification that looked for everyone it knew of.
 */
export function peopleNotLookedForWords({
  peopleNotRead = [],
  ownersKept,
}: Pick<MaskingVerification, 'peopleNotRead' | 'ownersKept'>): string[] {
  const said = ({ objectApiName, code, people, from }: MaskingPeopleNotRead): string => {
    const records = `the ${from.join(', ')} records`;
    if (people === undefined) {
      return `the names ${records} lead to through ${objectApiName}, which could not be read (${code})`;
    }
    const named =
      `the name${people === 1 ? '' : 's'} of ${people} ${objectApiName} ` +
      `record${people === 1 ? '' : 's'} ${records} point at`;
    return code === PAST_THE_NAMES_HELD
      ? `${named}, past the most names a verification holds: read the texts of these records`
      : `${named}, which could not be read (${code})`;
  };
  const isPast = ({ code }: MaskingPeopleNotRead): boolean => code === PAST_THE_NAMES_HELD;
  const past = peopleNotRead.filter(isPast).map(said);
  const lines = peopleNotRead.filter((each) => !isPast(each)).map(said);
  if (lines.length > 0) {
    lines[lines.length - 1] +=
      '. A text may still hold one of these names: give the user who reads them access to these ' +
      'records and to the fields that hold their names, then verify again';
  }
  lines.unshift(...past);
  if (ownersKept) lines.push('the names of users: the run kept the same owners');
  return lines;
}
