/**
 * The names a Sync and a Frozen dataset make up, drawn syllable by syllable:
 * `Grobimosan Velidatomer`, `Trisonevamas Conseil`. No one bears them, and no
 * text says them of something else.
 *
 * Drawn from lists of forty first names and forty last ones, 12,000 people had
 * 1,598 names, and 1,000 companies 128: the duplicate rules of the target met
 * two strangers as one. There are more than a billion first names here, four
 * billion last ones and thirty billion companies, so that each name read has
 * one of its own, drawn from it alone: nothing is kept of what was given, and neither the
 * order of the records nor how many come changes what one is called.
 */

const VOWELS = ['a', 'e', 'i', 'o', 'u'];

/** What a name opens with, before a vowel. */
const OPENINGS = 'b br d dr f fl g gl gr l m n p pr r s t tr v z'.split(' ');

/** The syllables within a name. */
const SYLLABLES = 'b d f g j k l m n p r s t v z'
  .split(' ')
  .flatMap((consonant) => [...VOWELS, 'ia'].map((vowel) => consonant + vowel));

/** How many of them stand between the first syllable and the ending. */
const WITHIN = 3;

/** What a first name ends with. */
const FIRST_NAME_ENDINGS =
  'n l s r na la ra ne le lin nel ric dan mir vin ron tis das lia nor'.split(' ');

/** What a last name and a company end with. */
const LAST_NAME_ENDINGS = (
  'mont val court ford berg sen son ric dal nec rec vic lac tan man din bin nier tier lier ' +
  'rat not let ret vet ber ger ler mer ner ser ter ver las mas nas ras tas vas los ' +
  'nos ros tos lin min rin tin vin zin del nel rel sel tel vel gan lan ran van dor'
).split(' ');

/** What a company is, after its name. */
const COMPANY_KINDS = [
  'Conseil',
  'Services',
  'Industries',
  'Solutions',
  'Groupe',
  'SAS',
  'Partenaires',
  'Logistique',
];

/**
 * What no name may hold, in the languages of those who read one: a syllable
 * after another now and then says a word nobody wants on a record.
 */
const UNWANTED = new RegExp(
  'anal|anus|baka|bite|bran|busu|debil|debu|fag|figa|fod[ae]|fuk|gigol|gogol|jap|jod[aei]|jud|' +
    'kaka|kike|kuso|maric|moro|nabo|nazi|neg[aeiour]|nig|paki|ped[eo]|pene|peni|pija|pipi|piroc|' +
    'put[aeio]|rape|rola|salo|satan|sega|sida|suka|tarad|titi|vagi|viad|zizi|zob',
);

/** Which name is drawn. */
export type MadeUpNameKind = 'firstName' | 'lastName' | 'company';

/**
 * A name made up from a stream of bytes, `byte` giving the next one: the same
 * bytes give the same name.
 */
export function madeUpName(kind: MadeUpNameKind, byte: () => number): string {
  const from = (list: readonly string[]): string => list[(byte() * 256 + byte()) % list.length];
  const endings = kind === 'firstName' ? FIRST_NAME_ENDINGS : LAST_NAME_ENDINGS;
  let name: string;
  do {
    const within = Array.from({ length: WITHIN }, () => from(SYLLABLES));
    name = from(OPENINGS) + from(VOWELS) + within.join('') + from(endings);
  } while (UNWANTED.test(name));
  const written = name.charAt(0).toUpperCase() + name.slice(1);
  return kind === 'company' ? `${written} ${from(COMPANY_KINDS)}` : written;
}
