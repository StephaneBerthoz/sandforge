/**
 * The personal fields one field alone does not tell, and the fields of its
 * object do.
 *
 * "Nombre", "Nome", "Nom", "Name" and "Naam" name a product as often as a
 * person, and "nombre" counts in French: alone, none is read as someone's.
 * Beside the other half of the name it is: `Nom__c` with `Prenom__c`,
 * `Nombre_Contacto__c` with `Apellido_Contacto__c`. The first name was
 * replaced there, and the last name went as the source held it.
 *
 * A NIF is a company's as often as a person's, and "RG", a Brazilian identity
 * card, two letters of anything: read beside the name of a person, and beside
 * a CPF.
 *
 * Pure: names in, names out.
 */

import { PEOPLE_WORDS, apiNameWords, saysWhoseOrWhich } from '@sandforge/shared';

/** A field an admin added: the platform's `Name` is the record's own, whatever stands beside. */
const CUSTOM = /__p?c$/i;

/** A word for a name, the word that makes it a half of someone's, and which half it is then. */
interface HalfOfAName {
  name: RegExp;
  beside: RegExp;
  is: 'first' | 'last';
  /** Whether a word for a person beside it makes it their whole name: the English "Spouse Name". */
  wholeWithAPerson?: true;
}

const HALVES: readonly HalfOfAName[] = [
  { name: /^nombres?$/, beside: /^apellidos?$/, is: 'first' },
  { name: /^nome$/, beside: /^(?:cognome|cognomi|sobrenomes?)$/, is: 'first' },
  { name: /^nom$/, beside: /^prenoms?$/, is: 'last' },
  { name: /^name$/, beside: /^vornamen?$/, is: 'last', wholeWithAPerson: true },
  { name: /^naam$/, beside: /^voorna(?:am|men)$/, is: 'last' },
  // Japanese in Latin letters, the last name first.
  { name: /^sei$/, beside: /^mei$/, is: 'last' },
  { name: /^mei$/, beside: /^sei$/, is: 'first' },
];

/** Words that join a name to whose it is: "nom du client", "nombre de la madre". */
const JOINING = /^(?:de|du|des|del|do|da|di|der|van|la|le|l|d|\d+)$/;

/**
 * Which half of someone's name a field holds, where something else says it is
 * a person's: the field beside it ({@link halvesOfNamesIn}), a rule, the
 * org's classification. Its API name alone does not say so, and a full name,
 * `Nombre_Completo__c`, is no half.
 *
 * @param apiName - The field's API name.
 */
export function halfOfAName(apiName: string): 'first' | 'last' | undefined {
  if (!CUSTOM.test(apiName)) return undefined;
  const words = apiNameWords(apiName);
  const half = HALVES.find(({ name }) => words.some((word) => name.test(word)));
  const isAlone = words.every(
    (word) =>
      half?.name.test(word) === true ||
      (half?.wholeWithAPerson !== true && PEOPLE_WORDS.has(word)) ||
      JOINING.test(word),
  );
  return isAlone ? half?.is : undefined;
}

/** Words that say which of someone's last names a field holds: `Apellido_Paterno__c`, `Primer_Apellido__c`. */
const WHICH_LAST_NAME = /^(?:paterno|materno|primer|primero|segundo|\d+)$/;

/** A name but for one of its words: two halves of one person's name are left the same. */
function without(words: readonly string[], at: number): string {
  return words.filter((word, index) => index !== at && !WHICH_LAST_NAME.test(word)).join(' ');
}

/**
 * Of the names of the texts of an object, those that hold the half of
 * someone's name another of them does not.
 *
 * @param names - The API names of the object's texts.
 */
export function halvesOfNamesIn(names: readonly string[]): ReadonlySet<string> {
  const read = names.map((name) => ({ name, words: apiNameWords(name) }));
  const halves = new Set<string>();
  for (const { name: half, beside } of HALVES) {
    const others = new Set(
      read.flatMap(({ words }) => {
        const at = words.findIndex((word) => beside.test(word));
        return at < 0 ? [] : [without(words, at)];
      }),
    );
    if (others.size === 0) continue;
    for (const { name, words } of read) {
      const at = words.findIndex((word) => half.test(word));
      if (at >= 0 && CUSTOM.test(name) && others.has(without(words, at))) halves.add(name);
    }
  }
  return halves;
}

/** Whether a name says these letters, and beside them only whose the number is or that it is one. */
function saysOnly(name: string, letters: string): boolean {
  const words = apiNameWords(name);
  return (
    words.includes(letters) && words.every((word) => word === letters || saysWhoseOrWhich(word))
  );
}

/**
 * Of the names of the texts of an object, those of a number that identifies
 * someone only beside another field: a NIF beside a person's name, an RG
 * beside a CPF.
 *
 * @param names - The API names of the object's texts.
 * @param holdsAName - Whether a field holds a person's name, by its API name.
 */
export function numbersReadBeside(
  names: readonly string[],
  holdsAName: (name: string) => boolean,
): ReadonlySet<string> {
  const numbers = (letters: string, isRead: () => boolean): string[] => {
    const found = names.filter((name) => saysOnly(name, letters));
    return found.length > 0 && isRead() ? found : [];
  };
  return new Set([
    ...numbers('nif', () => names.some(holdsAName)),
    ...numbers('rg', () => names.some((name) => saysOnly(name, 'cpf'))),
  ]);
}
