/**
 * The civilities a text calls someone by, before their last name — "Mme
 * Lindqvist", "Herr Dr. Weber", "Sra. Rey" — or after it: "佐藤様", "Sato-san".
 *
 * The word after a civility is someone's name, whatever word it is: "M. Petit"
 * is no small thing. Some civilities are a word, a unit or an initial as well,
 * and say it less surely: "Me" is a French lawyer and an English pronoun, "D."
 * a Spanish one and the first letter of Daniel, "miss" a verb, "don" a gift.
 *
 * Pure: what stands before or after a name in, how surely it says one out.
 */

/**
 * How surely a civility says that a name follows it: `sure` whatever the name;
 * `written` of one with its capital, "Don Rey"; `weak` of one that is no word
 * a sentence says, "Me Weber" and not "Call Me Long".
 */
export type Civility = 'sure' | 'written' | 'weak';

/** Those that say nothing else, whatever their case, with their dot or without. */
const SURE_WORDS =
  'mrs mr mister messrs mmes mme mlles mlle messieurs monsieur mesdames madame mesdemoiselles ' +
  'mademoiselle dre dr docteur doctor doktor doctora doutora doutor drs dra profesora profesor ' +
  'professora professor professeur prof ma[iî]tre herren herrn herr frau fr[aä]ulein frl sras sra ' +
  'srtas srta sres se[nñ]or(?:es|as|ita|a)? senhor(?:es|as|ita|a)? do[nñ]a d[nñ]a sig signora ' +
  'signor dott dottore dottoressa dhr mevr mevrouw meneer';

/** Those that are another word as well, each as it is written for a civility. */
const WRITTEN_WORDS = 'M Miss Ms Pr Fr Hr Sr D Dª Don Dom Sir Lady Rev Mx';
const WEAK_WORDS = 'Me ME PR pr MS ms MISS miss FR HR hr SR sr DON don';

/** No word nor apostrophe right before a civility. */
const APART_BEFORE = String.raw`(?<![\p{L}\p{M}\p{N}'\u2019&-])`;

/** Nor a number before one that is a unit as well: "24 hr long", "5 m. long", and not "le 12 Mme Petit". */
const STARTS = String.raw`${APART_BEFORE}(?<!\d[^\S\r\n]?)`;

/** What stands between a civility and the name: spaces on one line, after a dot or not. */
const APART = String.raw`(?:\.[ªa]?[^\S\r\n]*|[^\S\r\n]+)$`;

const either = (list: string): string => `(?:${list.split(' ').join('|')})`;

const SURE = new RegExp(`${APART_BEFORE}${either(SURE_WORDS)}${APART}`, 'iu');
/** What a size or a choice is said with: the "M" and the "D" after it are no one's. */
const NO_SIZE = String.raw`(?<!(?:[Tt]aille|TAILLE|[Ss]ize|SIZE|[Gg]r(?:ö|oe)(?:ß|ss)e|[Tt]alla|[Tt]amanho|[Oo]ption|[Pp]lan)[^\S\r\n]+)`;
const WRITTEN = new RegExp(`${NO_SIZE}${STARTS}${either(WRITTEN_WORDS)}${APART}`, 'u');
const WEAK = new RegExp(`${STARTS}${either(WEAK_WORDS)}${APART}`, 'u');

/** "D." at the start of a line, the fourth of a list as well: "D. Price list". */
const FOURTH = /(?:^|[\r\n])[^\S\r\n]*D\.[^\S\r\n]*$/;

/** "M." and "MM.", as sure as any with their dot. */
const M_AND_ITS_DOT = new RegExp(
  String.raw`${NO_SIZE}(?:${APART_BEFORE}MM?|${STARTS}m)\.[^\S\r\n]*$`,
  'u',
);

/** Several people named after one civility: "MM. Weber et Petit", "Mmes Weber, Klein et Petit". */
const SEVERAL = new RegExp(
  String.raw`${STARTS}(?:MM\.?|Mmes|Mlles|Messieurs|Mesdames|Messrs\.?|Herren|Sres\.?|Sras\.?|Srs\.?)[^\S\r\n]*` +
    String.raw`(?:\p{Lu}[\p{L}\p{M}'\u2019-]*[^\S\r\n]*(?:,|et|and|&|und|y|e)[^\S\r\n]+){1,3}$`,
  'u',
);

/** An initial of a first name after a civility, one of "M. J.-P. Weber" or "Mr J Smith". */
const INITIAL = /(?<![\p{L}\p{M}])\p{Lu}(?:\.[^\S\r\n]*-?|-|[^\S\r\n]+)$/u;

/**
 * The words a civility ends with, without their case nor their accents: a
 * text is read for one only after them, or after what joins two people.
 */
const LAST_WORDS: ReadonlySet<string> = new Set(
  (
    'mrs mr mister messrs mmes mme mlles mlle messieurs monsieur mesdames madame mesdemoiselles ' +
    'mademoiselle dre dr docteur doctor doktor doctora doutora doutor drs dra profesora profesor ' +
    'professora professor professeur prof maitre herren herrn herr frau fraulein frl sras sra srtas ' +
    'srta sres senor senores senoras senorita senora senhor senhores senhoras senhorita senhora dona ' +
    'dna sig signora signor dott dottore dottoressa dhr mevr mevrouw meneer me m mm pr ms miss fr hr ' +
    'sr srs d dª da don dom sir lady rev mx et and und y e a'
  ).split(' '),
);

/** Whether a civility may end right before a name, by the word before it, folded: one letter may be an initial. */
export function mayBeACivility(word: string): boolean {
  return word.length === 1 || LAST_WORDS.has(word);
}

/** What says a civility at the end of what stands before a name; undefined for none. */
export function civilityBefore(before: string): Civility | undefined {
  if (SURE.test(before) || M_AND_ITS_DOT.test(before) || SEVERAL.test(before)) return 'sure';
  if (WRITTEN.test(before)) return FOURTH.test(before) ? 'weak' : 'written';
  if (WEAK.test(before)) return 'weak';
  const initial = INITIAL.exec(before);
  return initial ? civilityBefore(before.slice(0, initial.index)) : undefined;
}

/** What a name in letters of Japan or China is called by, right after it, a role among them. */
const HONORIFICS =
  '様|さま|さん|氏|先生|殿|くん|君|ちゃん|社長|会長|部長|課長|係長|店長|専務|常務|取締役|主任|教授|弁護士|女士|小姐';

/** The same, where a text is read for each of them. */
export const HONORIFIC = new RegExp(HONORIFICS, 'gu');

/** With those of China and of Korea that the rules someone wrote do not read, "王经理", "김 부장님", "김민준 씨". */
export const HONORIFIC_IN_ANY = new RegExp(
  `${HONORIFICS}|老师|经理|主管|师傅|太太|医生|律师|阿姨|` +
    '(?:고객|선생|사장|대표|부장|차장|과장|대리|팀장|교수|박사|원장|여사|씨)?님|씨|여사',
  'gu',
);

/** An honorific in latin letters: "Sato-san", "Sato san", "Suzuki sensei". */
const HONORIFIC_AFTER =
  /^(?:-[Ss]an|-[Ss]ama|(?:[^\S\r\n]|-)(?:san|sama|sensei|senpai))(?![\p{L}\p{M}])/u;

const HONORIFIC_NEXT = new RegExp(String.raw`^[ \u3000]?(?:${HONORIFICS})`, 'u');

/** Whether what stands right after a name calls its person by it: "Sato-san", "Lindqvist様". */
export function isHonorificAfter(after: string): boolean {
  return HONORIFIC_AFTER.test(after) || HONORIFIC_NEXT.test(after);
}

/** Whether a word, folded, may be an honorific, or start with one. */
export function mayBeAnHonorific(word: string): boolean {
  if (word.charCodeAt(0) > 0x3000) return HONORIFIC_NEXT.test(word);
  return word.startsWith('s') && /^(?:san|sama|sensei|senpai)$/.test(word);
}
