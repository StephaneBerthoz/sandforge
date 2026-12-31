/**
 * A name as a sentence writes it where its language ends a word by its role in
 * it, "Письмо от Владимира Зуева", "Umowa dla Łukasza Wiśniewskiego", "Κύριε
 * Παπαδόπουλε", or joins to it the word before, "להתקשר ליעל כהן", "رسالة
 * لمحمد الخطيب": letter for letter, none of these words is the one the record
 * holds.
 *
 * - Of Russian, Ukrainian, Polish and Greek, a word is read back as each name
 *   it may be a form of ({@link formsOf}), with what the ending says: the two
 *   halves of a name stand side by side in the same one, but for a last name
 *   no ending is put on, "Анне Кац", "Marię Nowak" ({@link standTogether}).
 * - Of Hebrew and Arabic, the letter or two that mean "to", "and" or "from"
 *   are read apart from the name after them ({@link partsAttached}).
 *
 * What it does not read: any other language that declines a name, Czech or
 * Finnish, the plural of a family, and a name whose stem changes otherwise
 * than by a vowel that drops, "Марк" as "Марку" but not "Христос" as "Христа".
 *
 * Pure: a word without its case nor its accents in, the names it may be out.
 */

import { hasNoCapitals } from './firstNameNoCapital.js';

/** The languages a text is read in for the endings of its names. */
export type Declining = 'cyrillic' | 'polish' | 'greek';

const POLISH_LETTER = /[ąćęłńśźż]/iu;

/** A letter a text ends its names in one of these languages by, or writes in the other two. */
const SAYS_ITS_LANGUAGE =
  /[ąćęłńśźżĄĆĘŁŃŚŹŻ\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Hebrew}\p{Script=Arabic}]/u;

/** Whether a text may hold a name with an ending or a letter joined to it, by its letters. */
export const mayDecline = (text: string): boolean => SAYS_ITS_LANGUAGE.test(text);

/** What a last name of Poland is written with, or ends with. */
const OF_POLAND = /[ąćęłńśźż]|(?:sk|ck|dzk)[iay]$|(?:wicz|czyk|czak|[ií]ak|owna)$/iu;

const setOf = (words: string): ReadonlySet<string> => new Set(words.trim().split(/\s+/));

/** The most common of those that none of it tells, and the first names of the country, without their accents. */
const LASTS_OF_POLAND = setOf(`
  adamek banach banas bak baran bednarek bednarz bielak brzoza chmiel cichy cieslak cieslik czajka
  czech domagala duda dudek gajda gawron golab grabarz grzelak janik jurek kaczmarek kaczor kania
  kasprzak klimek kolodziej konieczna konieczny kopec kot kowal kowalik kozak krol kruk
  krupa kucharz kula kurek lis madej majchrzak malek mazur mazurek michalak michalik
  milczarek mroz musial nowak olejnik owczarek pajak pawlak pawlik piatek pietrzak polak
  ratajczak rogala rybak sikora skiba smolen sobczak socha sowa sroka stachura stepien szczepaniak
  szczepanik szewczyk szulc szymczak tkacz tomczak tomczyk urban wieczorek wilk witek wnuk wojcik
  wojtas wrobel wrona zajac zieba
`);
const FIRSTS_OF_POLAND = setOf(`
  agnieszka aleksandra andrzej arkadiusz bartlomiej bartosz beata boguslaw bozena czeslaw dariusz
  elzbieta ewa ewelina grazyna grzegorz halina henryk iwona jacek jadwiga jakub jan janina janusz
  jaroslaw jerzy joanna jozef justyna kacper kamil karol katarzyna kazimierz krystyna krzysztof
  lech leszek lucyna lukasz maciej malgorzata marcin marek mariusz marzena mateusz michal
  mieczyslaw miroslaw monika pawel piotr przemyslaw radoslaw rafal roman ryszard slawomir
  stanislaw stefania szymon tadeusz tomasz urszula waldemar wieslaw witold wladyslaw wojciech
  zbigniew zdzislaw zenon zofia zuzanna zygmunt
`);

const withoutAccents = (name: string): string =>
  name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]+/g, '')
    .replaceAll('ł', 'l');

/**
 * Whether someone is of Poland, by their last name or by their first one: a
 * run that holds no one of it reads no text for the endings of its language
 * but one that writes its letters.
 */
export const isOfPoland = (last: string, first = ''): boolean =>
  OF_POLAND.test(last) ||
  LASTS_OF_POLAND.has(withoutAccents(last)) ||
  FIRSTS_OF_POLAND.has(withoutAccents(first));

/** Words of Polish a text that writes no accent still says it by; "nie" is one of German, and "pan" of English. */
const POLISH_WORD =
  /(?<![\p{L}\p{M}])(?:dla|umow[aye]|rozmow[aye]|pan[aiu]|panem|klient(?:a|ka|ki|em|owi)|spraw[aye]|faktur[aye]|zam[oó]wieni[ea]|zg[lł]oszeni[ea]|przez|dzwoni[lł]a?|jest|oraz|prosz[eę]|dotyczy|witam|pozdrawiam|spotkani[ea])(?![\p{L}\p{M}])/iu;

/**
 * Which language a text ends its names in; undefined for one that does not.
 *
 * @param byItsWords - Whether Polish written without its accents is told by its words.
 */
export function decliningIn(text: string, byItsWords = true): Declining | undefined {
  if (mayDecline(text)) {
    if (/\p{Script=Cyrillic}/u.test(text)) return 'cyrillic';
    if (/\p{Script=Greek}/u.test(text)) return 'greek';
    if (POLISH_LETTER.test(text)) return 'polish';
  }
  return byItsWords && POLISH_WORD.test(text) ? 'polish' : undefined;
}

/** The roles an ending may say, a bit each: whose, to whom, whom, with whom, about whom, called. */
const [G, D, A, I, P, V] = [1, 2, 4, 8, 16, 32];
/** The name as its record holds it. */
const ITSELF = 64;

/** A name a word may be a form of, and what its ending says. */
export interface FormOfAName {
  name: string;
  roles: number;
}

/** An ending, what the name ends with in its place, and what it says. */
type Ending = readonly [ending: string, ends: readonly string[], roles: number];

/**
 * The endings of each language, its letters without their accents: "й" is
 * read "и", "ї" "і", "ę" "e". The empty one is a name that ends on a consonant.
 */
const ENDINGS: Readonly<Record<Declining, readonly Ending[]>> = {
  cyrillic: [
    // Владимир, Зуев; Сергей, Андрій; Игорь.
    ['а', [''], G | A],
    ['у', ['', 'а'], D | A],
    ['ом', ['', 'ии', 'ыи', 'ои'], I | P],
    ['ем', ['', 'и', 'ь'], I],
    ['єм', ['и', 'ь'], I],
    ['ым', ['', 'ыи', 'ои'], I],
    ['им', ['', 'ии'], I],
    ['е', ['', 'и', 'ь', 'а', 'я'], P | D],
    ['ові', [''], D | P],
    ['еві', ['', 'и', 'ь'], D | P],
    ['єві', ['и', 'ь'], D | P],
    ['я', ['и', 'ь'], G | A],
    ['ю', ['и', 'ь', 'я'], D | A],
    // Анна, Ольга, Мария, Любовь; Зуева, Олена.
    ['ы', ['а'], G],
    ['и', ['а', 'я', 'ь'], G | D | P],
    ['ои', ['а', 'ая'], G | D | I | P],
    ['еи', ['а', 'я'], I | G | D | P],
    ['ою', ['а'], I],
    ['ею', ['а', 'я'], I],
    ['єю', ['я'], I],
    ['ью', ['ь'], I],
    ['і', ['', 'и', 'а', 'я'], G | D | P],
    ['оі', ['а'], G],
    ['іи', ['а'], D | P],
    ['о', ['а'], V],
    // Вишневский, Толстой, Білий; Вишневская.
    ['ого', ['ии', 'ыи', 'ои'], G | A],
    ['его', ['ии'], G | A],
    ['ому', ['ии', 'ыи', 'ои'], D | P],
    ['ему', ['ии'], D],
    ['ую', ['ая'], A],
  ],
  polish: [
    // Łukasz, Marek, Nowak.
    ['a', [''], G | A],
    ['owi', [''], D],
    ['em', [''], I],
    ['iem', [''], I],
    ['u', [''], P | V],
    ['ie', ['', 'a'], P | V | D],
    ['cie', ['t', 'ta'], P | V | D],
    ['dzie', ['d', 'da'], P | V | D],
    ['rze', ['r', 'ra'], P | V | D],
    ['le', ['l', 'la'], P | V | D],
    // Wiśniewski, Jerzy, Antoni.
    ['ego', ['', 'y'], G | A],
    ['emu', ['', 'y'], D],
    ['im', ['i'], I | P],
    ['ym', ['y'], I | P],
    // Anna, Monika, Maria, Kinga; Wiśniewska.
    ['y', ['a'], G],
    ['i', ['a', 'ia', 'ja'], G | D | P],
    ['ii', ['ia'], G | D | P],
    ['e', ['a'], A],
    ['ce', ['ka'], D | P],
    ['dze', ['ga'], D | P],
    ['o', ['a'], V],
    ['iej', ['a'], G | D | P],
    ['ej', ['a'], G | D | P],
  ],
  greek: [
    // Νίκος, Παπαδόπουλος; Γιάννης; Κώστας.
    ['ου', ['ος'], G],
    ['ο', ['ος'], A | V],
    ['ε', ['ος'], V],
    ['η', ['ης'], G | A | V],
    ['α', ['ας'], G | A | V],
    // Μαρία, Ελένη.
    ['ας', ['α'], G],
    ['ης', ['η'], G],
  ],
};

function byLastLetter(endings: readonly Ending[]): ReadonlyMap<string, readonly Ending[]> {
  const by = new Map<string, Ending[]>();
  for (const one of endings) {
    const letter = one[0].slice(-1);
    by.set(letter, [...(by.get(letter) ?? []), one]);
  }
  return by;
}

/** The endings of each language by their last letter. */
const BY_LAST_LETTER: Readonly<Record<Declining, ReturnType<typeof byLastLetter>>> = {
  cyrillic: byLastLetter(ENDINGS.cyrillic),
  polish: byLastLetter(ENDINGS.polish),
  greek: byLastLetter(ENDINGS.greek),
};

/** The fewest letters a name keeps once its ending is off: "Ян" is as soon a "Яна". */
const STEM_FEWEST = 3;

/** A vowel that drops before an ending: "Павла" of Павел, "Marka" of Marek, "Льва" of Лев. */
const DROPPED: Readonly<Record<Declining, readonly string[]>> = {
  cyrillic: ['е', 'о'],
  polish: ['e'],
  greek: [],
};
const CONSONANTS_LAST = /[^аеёиоуыэюяєіїaeiouy]{2}$/u;

/** The words read already, by the language: a text says the same few again and again. */
const READ: Record<Declining, Map<string, readonly FormOfAName[]>> = {
  cyrillic: new Map(),
  polish: new Map(),
  greek: new Map(),
};
const READ_MOST = 20_000;

/**
 * The names a word of a text may be a form of, itself not among them.
 *
 * @param word - The word, without its case nor its accents.
 */
export function formsOf(word: string, language: Declining): readonly FormOfAName[] {
  if (word.length <= STEM_FEWEST) return [];
  const read = READ[language];
  const known = read.get(word);
  if (known) return known;
  const forms: FormOfAName[] = [];
  for (const [ending, ends, roles] of BY_LAST_LETTER[language].get(word.slice(-1)) ?? []) {
    if (!word.endsWith(ending) || word.length - ending.length < STEM_FEWEST) continue;
    const stem = word.slice(0, word.length - ending.length);
    for (const end of ends) {
      forms.push({ name: stem + end, roles });
      if (end !== '' || !CONSONANTS_LAST.test(stem)) continue;
      const last = stem.slice(-1);
      const start = stem.slice(0, -1).replace(/ь$/u, '');
      for (const vowel of DROPPED[language]) forms.push({ name: start + vowel + last, roles });
    }
  }
  if (read.size >= READ_MOST) read.clear();
  read.set(word, forms);
  return forms;
}

/** A word that is the name itself, which some of its forms write alike: "Anną" of Anna, "Μαρία", "Любовь". */
export const itself = (name: string, language: Declining): FormOfAName => ({
  name,
  roles:
    ITSELF |
    (language === 'polish' && name.endsWith('a') ? A | I : 0) |
    (language === 'cyrillic' && name.endsWith('овь') ? A : 0) |
    (language === 'greek' && /[αη]$/u.test(name) ? A | V : 0),
});

const A_WOMAN = /[аяaαη]$/u;
/** A last name nothing is added to, whoever has it: "Шевченко", "Седых", "Fredro". */
const NEVER_ENDED = /(?:[оеуюэ]|[иы]х|[oeu])$/u;
/** One nothing is added to for a woman: "Кац", "Nowak", "Παπαδοπούλου". */
const NOT_OF_A_WOMAN = /(?:[^аеёиоуыэюяєіїaeiouyαεηιουω]|ου)$/u;

/**
 * Whether the two halves of a name side by side are written in the same role,
 * one of them at least with an ending: "Владимира Зуева", and not "Владимир
 * Зуеву", two people.
 */
export function standTogether(first: FormOfAName, last: FormOfAName): boolean {
  if (((first.roles | last.roles) & ITSELF) === 0) return (first.roles & last.roles) !== 0;
  if ((first.roles & last.roles & ~ITSELF) !== 0) return true;
  if ((first.roles & ITSELF) !== 0) return false;
  return (
    NEVER_ENDED.test(last.name) || (A_WOMAN.test(first.name) && NOT_OF_A_WOMAN.test(last.name))
  );
}

/**
 * The same where the text says no language, as "RE: Janem Nowakiem": both
 * halves end otherwise than the name does, and alike.
 */
export const areEndedAlike = (first: FormOfAName, last: FormOfAName): boolean =>
  ((first.roles | last.roles) & ITSELF) === 0 && (first.roles & last.roles) !== 0;

/** The name of someone's father between their two names, with its ending: "Владимира Ивановича Зуева". */
const OF_A_FATHER =
  /^\p{L}{2,}(?:(?:[оеи]вич|ьич)(?:а|у|ем|е|еві|ові)?|(?:овн|евн|[иі]вн|иничн)(?:а|ы|е|у|ои|ою|и|і))$/u;
export const isOfAFather = (word: string): boolean => OF_A_FATHER.test(word);

/**
 * Forms of a first name that are a word of the language as often, or another
 * name of it: "надежды" the hopes, "marka" a brand, "в марте" in March.
 */
const A_WORD = new Set(
  (
    'веры вере веру верои надежды надежде надежду надеждои любви любовью розы розе розу розои славы ' +
    'славе славу славои льва марта марте марту мартом мая мае маю мира миру миром миры мире света ' +
    'свету светом светы свете лады ладу ладе лилии лилию лилиеи виктории викторию жанны зори ' +
    'marka marce marki marke marku maja maju maje pola poli pole wiktorii nadziei nadzieje rozy roze ' +
    'jagody jagode malwy malwe zorzy zorze lilii lilie roku kuby kubie kube romy rome luby lube ' +
    'ειρηνης ειρηνη ελπιδας αγαπης σοφιας χαρας νικης ζωης κυριακης κυριακη παρασκευης αναστασιας ' +
    'ανατολης σταυρου σταυρο δοξας δοξα φως'
  ).split(' '),
);
export const isAWordInThisForm = (word: string): boolean => A_WORD.has(word);

/** What a street or a school is called by before whose name it has, in these languages. */
const NAMED_AFTER =
  /(?<![\p{L}\p{M}])(?:ул|улица|улице|улицы|вул|вулиця|вулиці|пр|просп|проспект|проспекте|пл|площадь|площа|пер|переулок|бул|бульвар|наб|метро|школа|театр|музей|ulica|ulicy|ul|aleja|alei|al|plac|placu|pl|skwer|rondo|osiedle|os|szkoła|οδός|οδο|οδού|πλατεία|πλατείας|λεωφόρος|λεωφ|λεωφόρου)\.?\s+(?:[\p{Lu}]\.?\s*){0,2}$/iu;

/** Whether what stands before a name says a street or a place of that name. */
export const isNamedAfterThem = (before: string): boolean => NAMED_AFTER.test(before);

const IN_HEBREW = /^\p{Script=Hebrew}/u;
const IN_ARABIC = /^\p{Script=Arabic}/u;
const PREFIXES_IN_HEBREW = /^(?:[ושהמלכב]\p{M}*){1,3}/u;
const PREFIXES_IN_ARABIC = /^(?:[ولبفك]\p{M}*){1,3}/u;

/** Those that say someone comes next, "to", "and", "from", "with"; "the" and "that" begin a word as often. */
const SAYS_SOMEONE = /^(?:ו?[למב]|ו|[وف]?[لب]|و)$/u;

/** A word of Hebrew or Arabic read as what is joined to it, then a name. */
export interface Attached {
  /** The letters before the name, as the text writes them. */
  prefix: string;
  /** The name, without its points nor its accents. */
  name: string;
  /** Whether the letters before it are none that begin a word as often. */
  isSure: boolean;
}

/**
 * The name a word of Hebrew or of Arabic holds after the letters joined to
 * it, "ליעל", "لمحمد", "للخطيب"; undefined for one that holds none.
 *
 * @param piece - The word, as the text writes it.
 * @param fold - How it is compared to a name.
 * @param isOfAName - Whether a word, folded, is of a name looked for.
 */
export function partsAttached(
  piece: string,
  fold: (word: string) => string,
  isOfAName: (word: string) => boolean,
): Attached | undefined {
  if (!hasNoCapitals(piece)) return undefined;
  const isHebrew = IN_HEBREW.test(piece);
  if (!isHebrew && !IN_ARABIC.test(piece)) return undefined;
  const all = (isHebrew ? PREFIXES_IN_HEBREW : PREFIXES_IN_ARABIC).exec(piece)?.[0] ?? '';
  const letters = all.match(/\p{L}\p{M}*/gu) ?? [];
  let prefix = '';
  for (const letter of letters) {
    prefix += letter;
    const rest = fold(piece.slice(prefix.length));
    if (rest.length < 2) return undefined;
    // "للخطيب": the "al" of the name after "to" is a second "l".
    const names = !isHebrew && letter.startsWith('ل') && rest.startsWith('ل') ? [`ا${rest}`] : [];
    const name = [rest, ...names].find(isOfAName);
    if (name !== undefined) return { prefix, name, isSure: SAYS_SOMEONE.test(fold(prefix)) };
  }
  return undefined;
}

/** One such letter by itself before a hyphen and a name: "ל-Marie", "ל־יעל". */
export const isAttachedByAHyphen = (word: string): boolean => /^[ושהמלכב]{1,2}$/u.test(word);
