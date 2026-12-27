/**
 * The first and the last name of the people an object holds, where field-level
 * security hides one of them from the user a run reads with.
 *
 * A describe lists what its user sees and nothing else: a name hidden there
 * was looked for in no text, and masked nowhere, without a word. Every person
 * of the platform has both, so one that is absent is hidden. Of a field an org
 * adds, nothing tells it apart from one that does not exist.
 */

/** Why a run has not read these names: the code of an org refusing a column it does not show. */
export const NAME_HIDDEN = 'INVALID_FIELD';

/** The platform's objects whose records are people, each with a first and a last name. */
const PEOPLE: ReadonlySet<string> = new Set(['contact', 'lead', 'individual']);

/** The two fields a person's name is made of. */
const NAMES = ['FirstName', 'LastName'] as const;

/**
 * Which of `FirstName` and `LastName` the user does not see on an object whose
 * records are people: contacts, leads, individuals, and the accounts of an org
 * that has person accounts. None for any other object.
 *
 * @param shown - The fields the object's describe lists.
 */
export function hiddenNamesOf(objectApiName: string, shown: Iterable<string>): string[] {
  const fields = new Set([...shown].map((name) => name.toLowerCase()));
  const object = objectApiName.toLowerCase();
  const people = PEOPLE.has(object) || (object === 'account' && fields.has('ispersonaccount'));
  return people ? NAMES.filter((name) => !fields.has(name.toLowerCase())) : [];
}
