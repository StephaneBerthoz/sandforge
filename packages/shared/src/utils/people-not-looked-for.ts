import type { MaskingVerification } from '../types/maskingVerification.types.js';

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
  const lines = peopleNotRead.map(({ objectApiName, code, people, from }) => {
    const records = `the ${from.join(', ')} records`;
    return people === undefined
      ? `the people ${records} lead to through ${objectApiName}, which could not be read (${code})`
      : `the name${people === 1 ? '' : 's'} of ${people} ${objectApiName} ` +
          `record${people === 1 ? '' : 's'} ${records} point at, which could not be read (${code})`;
  });
  if (lines.length > 0) {
    lines[lines.length - 1] +=
      '. A text may still hold one of these names: give the user who reads them access to these ' +
      'records and to the fields that hold their names, then verify again';
  }
  if (ownersKept) lines.push('the names of users: the run kept the same owners');
  return lines;
}
