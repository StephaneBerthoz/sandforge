/**
 * The titles a text calls someone by besides the civilities every text is read
 * for (`civilities.ts`): a rank, "Capt. Kesselring", a profession, "Lic. Rey",
 * a rank of the clergy, and the "Mr" and "Mrs" of the languages the names of a
 * run are read in, "Pan Wiśniewski", "г-н Кузнецов", "κ. Παπαδόπουλος", "Sayın
 * Yıldırım". "Yıldırım Bey" says it after the name.
 *
 * Many of them are a word, a thing or a place as well: "General Price list",
 * "a coach", the "pan" of a kitchen and the "г." of a town. Each says how
 * surely it calls someone, as a civility does; and none does where it names a
 * street or a brand: "avenue du Général Leclerc", "Captain Morgan".
 *
 * Pure: what stands before or after a name in, how surely it says one out.
 */

import { civilityBefore, type Civility } from './civilities.js';
import { isOfPoland } from './declinedNames.js';
import { plainLetters } from './lettersFolded.js';

/** How surely a title says that a name follows it: as a civility does, or never without someone reading it again. */
export type SaidByATitle = Civility | 'unsure';

/** Those that say nothing else, with their dot or without. */
const SURE = `
  capt cpt sgt sgto cpl cmdr lcdr revd reverend reverendo reverenda monseigneur monsignor
  madam ma'am hrn sig.ra sig.na sig.re dott.ssa prof.ssa prof.dr avv.to dipl.-ing dipl.-kfm dipl.-inf dipl.-math
  г-н г-на г-ну г-ном г-не г-жа г-жи г-же г-жу г-жой г-жею господин господина господину господином
  господине госпожа госпожи госпоже госпожу госпожой гр-н гр-ка гражданин гражданина гражданину
  гражданка гражданки гражданке гражданку д-р д-ра д-ру доктор доктора доктору доктором
  профессор профессора профессору профессором проф тов товарищ
  пан пана пану панові паном пане пані панна панни панні добродій добродійка професор професора
  κος κον κου κα κασ κ.κ κυριος κυριον κυριε κυριου κυριο κυρια κυριας κυριαν δρ δις δεσποινις
  δεσποινιδα καθηγητης καθηγητη καθηγητρια
  sayin judr mudr rndr phdr paeddr mvdr jonkheer domnul domnului doamna doamnei
  السيد السيدة الأستاذ الأستاذة الدكتور الدكتورة الآنسة المهندس المهندسة מר גב גברת ד"ר ד״ר עו"ד עו״ד
`;

/** Ranks and professions, which call whoever stands after them with a capital, whatever word their name is. */
const WRITTEN = `
  captain colonel lieutenant sergeant corporal commander lt
  capitaine commandant lieutenant sergent adjudant caporal abbe veuve vve
  hauptmann oberst leutnant oberleutnant feldwebel kapitan pfarrer pfarrerin rechtsanwalt
  rechtsanwaltin kommissar kommissarin
  capitan coronel teniente sargento comandante capitao tenente capitano tenente colonnello maresciallo
`;

/** Those that are a word, a thing or a cut word as well: of a name that is no word a sentence says. */
const WEAK = `
  major general manager director judge justice father brother sister coach chef president officer nurse inspector
  detective pastor rabbi imam bishop senator governor ambassador chancellor master constable sheriff
  lieut cllr atty mgr
  generale juge pere soeur frere presidente directeur directrice inspecteur inspectrice notaire avocat
  avocate infirmier infirmiere conseiller conseillere
  richter richterin inspektor inspektorin schwester direktor direktorin notar magister
  licenciado licenciada ingeniero ingeniera arquitecto arquitecta abogado abogada padre fray juez
  engenheiro engenheira arquiteto arquiteta advogado advogada
  avvocato avvocatessa ingegnere geometra ragioniere
  inz ks ksiadz ksiedza ksiedzu mec mecenas mecenasa kpt plk ppłk sierzant
  doc slecna slecno slecnu mw mej fru frk froken herre herra rouva neiti
  лікар майор майора майору капитан капитана капитану полковник полковника полковнику генерал
  генерала генералу лейтенант капітан
`;

/** Those that call no one without their dot, as surely as a word does: "col" is a column, and "p" a letter. */
const DOTTED = `
  col gen maj adm hon eng ing lic arq abog adv avv rag geom arch mag bc mgr ra cne cdt lcl adj cap cel
  ten p sl sn dl гр п
`;

/** Those a town, a thing or a word of another language is as often said by. */
const UNSURE_DOTTED = 'г т';
const UNSURE = 'bay bayan';

/** The "Mr" and "Mrs" of Poland and of the Czechs, whose first one is a word of a kitchen, of bread, of a god. */
const PAN: ReadonlySet<string> = new Set(
  'pan pana panu panem pane panie pani pania panstwo panstwa panstwu panowie panove'.split(' '),
);

/** What says that a text is of one of these two languages, or its name of one. */
const OF_THEIRS = /[ąćęłńśźżěščřžýůďťň]|(?:ová|ové|ovou)(?![\p{L}\p{M}])/iu;

/** A word without its case nor its accents, as a text is compared by. */
const folded = (word: string): string =>
  plainLetters(
    word
      .toLowerCase()
      .normalize('NFD')
      .replace(/\p{M}+/gu, ''),
    true,
  );

const wordsOf = (list: string): string[] => list.trim().split(/\s+/).map(folded);

/** Each title without its case nor its accents, with how surely it says someone; one that wants its dot ends with it. */
const TITLES: ReadonlyMap<string, SaidByATitle> = new Map<string, SaidByATitle>([
  ...wordsOf(UNSURE).map((title) => [title, 'unsure'] as const),
  ...wordsOf(UNSURE_DOTTED).map((title) => [`${title}.`, 'unsure'] as const),
  ...wordsOf(DOTTED).map((title) => [`${title}.`, 'weak'] as const),
  ...wordsOf(WEAK).map((title) => [title, 'weak'] as const),
  ...wordsOf(WRITTEN).map((title) => [title, 'written'] as const),
  // The lower-case kappa of "κύριος"; a capital one is an initial, "Κ. Παπαδόπουλος".
  ['κ.', 'sure'],
  ...wordsOf(SURE).map((title) => [title, 'sure'] as const),
]);

/** What the doctors of German, of Polish and of Latin hold after theirs: "Dr. med. Weber", "dr hab. Nowak". */
const FACULTY =
  'n med phil jur iur rer nat ing dent vet pol oec h c hab habil theol sc techn univ mult';
const OF_A_FACULTY = new RegExp(
  String.raw`(?<![\p{L}\p{M}])(?:dr|prof|doc|doz|pd)\.?(?:\s*(?:${FACULTY.split(' ').join('|')})(?![\p{L}\p{M}])\.?)+[^\S\r\n]*$`,
  'iu',
);

/** Two ranks, of which the second says a column by itself: "Lt Col Price", "Sgt. Maj. Long". */
const TWO_RANKS =
  /(?<![\p{L}\p{M}])(?:lt|lieut|sgt|maj|brig|col)\.?[^\S\r\n]+(?:col|cdr|cmdr|maj|gen)\.?[^\S\r\n]+$/iu;

/** The last word before a name, those a dot, a hyphen or an apostrophe joins to it among them, and its dot. */
const LAST_BEFORE =
  /(?<![\p{L}\p{M}\p{N}&])([\p{L}\p{M}]+(?:(?:\.-|[.'\u2019"\u05f4-])[\p{L}\p{M}]+)*)(['\u2019\u05f3]?)(\.?)([^\S\r\n]*)$/u;

/** A street, a square or a school before a title: whose name it has is no one the text means. */
const NAMED_AFTER =
  /(?<![\p{L}\p{M}])(?:rue|avenue|av|ave|boulevard|bd|bld|blvd|all[ée]es?|impasse|quai|place|pl|square|cours|route|chemin|pont|parc|gare|stade|lyc[ée]e|coll[èe]ge|[ée]cole|h[ôo]pital|clinique|caserne|calle|c\/|avenida|avda|plaza|paseo|viale|via|corso|piazza|rua|pra[çc]a|largo|stra(?:ß|ss)e|platz|ulica|ulicy|ul|aleja|alei|al|plac|rondo|ulice|n[áa]m[ěe]st[íi]|улица|улице|ул|вул|вулиця|площадь|пл|проспект|пр|οδός|οδού|πλατεία|λεωφόρος)\.?[^\S\r\n]+(?:(?:du|de|des|de la|del|della|dos|do|da|των|του|της)[^\S\r\n]+|de l['\u2019])?$/iu;

/** What is sold or shown under a title and a name. */
const BRANDS: ReadonlySet<string> = new Set(
  (
    'captain morgan,captain cook,captain america,captain marvel,captain crunch,general lee,' +
    'general mills,general motors,general electric,general dynamics,general atomics,major tom,' +
    'major lazer,colonel sanders,colonel mustard,judge dredd,chef boyardee,master lock,' +
    'veuve clicquot,veuve damaz,sister act,father christmas,president wilson,president roosevelt,' +
    'president kennedy,president lincoln,president carter,president bush,president clinton,' +
    'peter pan,pan american,brother industries'
  ).split(','),
);

/** The words a title ends with: a text is asked for one only after them. */
const LAST_WORDS: ReadonlySet<string> = new Set([
  ...[...TITLES.keys()].map(
    (title) =>
      title
        .split(/[.'"\u05f4-]+/)
        .filter(Boolean)
        .at(-1) ?? '',
  ),
  ...PAN,
  ...FACULTY.split(' '),
]);

/** Whether a title may end right before a name, by the word before it, folded. */
export const mayBeATitle = (word: string): boolean => word.length === 1 || LAST_WORDS.has(word);

/** What a title written by itself says, "Capt.": undefined for any other word, one a sentence says as often among them. */
export function titleIn(part: string): 'sure' | 'written' | undefined {
  const says = TITLES.get(folded(part).replace(/\.$/, ''));
  return says === 'sure' || says === 'written' ? says : undefined;
}

/** An initial of a first name after a title: "Capt. J. Kesselring". */
const INITIAL = /(?<=[^\S\r\n.])\p{Lu}(?:\.[^\S\r\n]*-?|[^\S\r\n]+)$/u;

/** A number right before a title that is a unit or a page as well: "5 p. Weber". */
const COUNTED = /\d[^\S\r\n]?$/;

/**
 * What says a title at the end of what stands before a name; undefined for none.
 *
 * @param name - The name, by its writing.
 * @param after - What stands after it.
 */
export function titleBefore(before: string, name: string, after: string): SaidByATitle | undefined {
  const initial = INITIAL.exec(before);
  if (initial) return titleRightBefore(before.slice(0, initial.index), name, after);
  return titleRightBefore(before, name, after);
}

function titleRightBefore(before: string, name: string, after: string): SaidByATitle | undefined {
  if (OF_A_FACULTY.test(before)) return 'sure';
  if (TWO_RANKS.test(before)) return 'written';
  const read = LAST_BEFORE.exec(before);
  if (!read) return undefined;
  const [all, written, , dot, space] = read;
  if (dot === '' && space === '') return undefined;
  const title = folded(written);
  // A capital alone is the initial of a first name, "К. Зуев".
  if (written.length === 1 && written !== written.toLowerCase()) return undefined;
  const ahead = before.slice(0, before.length - all.length);
  // "Monsieur le Président Petit", "Mr Justice Price", "Herrn RA Weber": called twice.
  const isCalled = civilityBefore(ahead.replace(ARTICLE, ' ')) !== undefined;
  const says = PAN.has(title)
    ? sayPan(ahead, name, after)
    : (saysOf(title, dot, isCalled) ?? saysOf(title.replace(/^.*[.'\u2019]/u, ''), dot, isCalled));
  if (says === undefined || NAMED_AFTER.test(ahead)) return undefined;
  if (says !== 'sure' && COUNTED.test(ahead)) return undefined;
  return BRANDS.has(`${title} ${folded(name)}`) ? undefined : says;
}

/** An article between a civility and a title: "Madame la Présidente". */
const ARTICLE = /[^\S\r\n]+(?:le|la|el|il|der|die|o|a)[^\S\r\n]+$/u;

function saysOf(title: string, dot: string, isCalled: boolean): SaidByATitle | undefined {
  const says = (dot === '' && !isCalled ? undefined : TITLES.get(`${title}.`)) ?? TITLES.get(title);
  return says !== undefined && isCalled ? 'sure' : says;
}

/** Whether what a street, a square or a school is called by stands before a civility: "rue du Docteur Roux". */
export const isAStreetsTitle = (before: string): boolean => {
  const read = LAST_BEFORE.exec(before);
  return read !== null && NAMED_AFTER.test(before.slice(0, before.length - read[0].length));
};

/** "Pan" is Mr where the text or the name is of Poland or of the Czechs, and a number after it is a size. */
function sayPan(ahead: string, name: string, after: string): SaidByATitle | undefined {
  if (/^[^\S\r\n]*\d/.test(after)) return undefined;
  const isOfTheirs = OF_THEIRS.test(name) || isOfPoland(name) || OF_THEIRS.test(ahead + after);
  return isOfTheirs ? 'written' : 'unsure';
}

/** What a name is called by after it in Turkish, "Yıldırım Bey", with what its sentence joins to it. */
const TITLE_AFTER =
  /^[^\S\r\n]+(?:Bey|BEY|Han[ıi]m|HANIM|Efendi)(?:['\u2019][\p{L}\p{M}]+)?(?![\p{L}\p{M}])/u;

/** Whether what stands right after a name calls its person by it. */
export const isTitleAfter = (after: string): boolean => TITLE_AFTER.test(after);

/** Whether a word, folded, may be such a title. */
export const mayBeATitleAfter = (word: string): boolean => AFTER_A_NAME.has(word);
const AFTER_A_NAME: ReadonlySet<string> = new Set(['bey', 'hanim', 'efendi']);
