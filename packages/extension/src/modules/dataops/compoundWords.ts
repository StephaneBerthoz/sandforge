/**
 * Whether a hyphen after the last name of someone joins another name to it,
 * "Marie Dupont-Hahn", or makes one word of a sentence with it: "please grant
 * long-term access" names no Grant Long, nor does "the plug will short-circuit
 * the board" name a Will Short. Read as names, both words went, and the end of
 * the compound with them.
 *
 * A last name that is no word says someone however it is typed. One that is a
 * word as well does with its capital and that of the name joined to it, "Grant
 * Long-Smith"; in a title or in capitals, "Grant Long-Term Access", someone
 * reads it again.
 *
 * Asked in a text that is not about the person: in one that is, the last name
 * is theirs (`RunNames`).
 *
 * Pure: the words as the text writes them in, what they say out.
 */

import { readsAs } from './commonLastNames.js';
import { CAPITAL, folded } from './firstNameAlone.js';

const setOf = (words: string): ReadonlySet<string> => new Set(words.trim().split(/\s+/));

/** Words a compound begins by that no list of common last names holds. */
const BEGINS_A_COMPOUND = setOf(`
  double triple single quick fast slow high low cross self full half deep wide hard soft light heavy hot cold
  over under pre post off back down up out rain rains wind demi semi plein pleine haut haute bas basse
  contre arriere avant sous hoch tief schnell alta alto bajo baja meio meia
`);

/** What a hyphen joins to a word and to no name, folded: "long-term", "short-circuit", "best-match", "petit-déjeuner". */
const ENDS_A_COMPOUND = setOf(`
  term terms distance standing range ranging haul lasting lived life winded suffering running play grain awaited
  sought sleeve sleeved sleeves stay stays cut cuts circuit circuits circuited circuiting list lists listed listing
  haired hand handed hander sight sighted staffed dated fuse tempered overdue wave selling seller sellers practice practices
  match matches matched matching mix effort efforts in out of off on up down by to with before after than check checks
  checked checking click clicks clicked clicking side sided edge edged level fit fitting fits stop stops
  day days week weeks month months year years hour hours minute minutes step steps size sized scale class quality grade
  priced valued volume end ended line lines lined proof tight like less wide shape shaped coated colour coloured color
  colored label labels board boards boarded wash washed washing paper papers screen screens space spaced spacing collar
  power powered water watering spot spots point points pointed poll polls polling market marketing pack packed packing
  load loads loaded loading print prints printed printing post posts posted posting stamp stamped stamping way ways house
  hold held holding time timed timer times key keys keyed text texts edit edits edited editing count counts counted counting
  sort sorted sorting speed start started starting made making named naming known look looking looks feel feeling
  de du des dejeuner dejeuners enfant enfants fils fille filles mere pere parent parents bourgeois beurre suisse four fours nom noms
  casse bec bleu bois gris rose rouge vert vin voisin marche chef cadeau vivant heure heures temps jour jours nuit coup
  fristig fristige fristigen zeit zeitig teilig teilige stellig formatig plazo plazos largo corto prazo prazos termine
`);

/** What two names, and one a hyphen joins to them, say: someone, words of the sentence, or either, for someone to read again. */
export type SaysJoined = 'name' | 'doubt' | 'words';

/**
 * What the two names of someone say before a hyphen and another word.
 *
 * @param last - Their last name, folded, by its last word.
 * @param written - The first word of the two names and the one before the hyphen, as the text writes them.
 * @param joined - The word the hyphen joins to them, likewise.
 */
export function saysJoined(
  last: string,
  written: readonly [first: string, last: string],
  joined: string,
): SaysJoined {
  const word = last.slice(last.lastIndexOf(' ') + 1);
  if (readsAs(word) === 'name' && !BEGINS_A_COMPOUND.has(word)) return 'name';
  const isACompound = ENDS_A_COMPOUND.has(folded(joined));
  if (!written.every((each) => CAPITAL.test(each))) return isACompound ? 'words' : 'doubt';
  // In capitals, as any word of the sentence is, or in a title.
  const isInAName = /\p{Ll}/u.test(written[1]) && CAPITAL.test(joined);
  return isInAName && !isACompound ? 'name' : 'doubt';
}
