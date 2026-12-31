/**
 * Whether a first name alone names its person in a script that has no
 * capitals: "اتصل محمد اليوم", "התקשרה יעל", "美咲さんから電話", "민준이가". In
 * any other, the capital is what tells Rose from a rose ({@link namesThemAlone}).
 *
 * It is asked of a first name of the text's own record or of someone that
 * record points at, as every first name alone is, and names them there. But:
 * - where the name is a common word of its language, "نور" a light, "שיר" a
 *   song, "未来" the future, "지원" a support, only beside what says someone,
 *   "السيدة نور", "未来さん", "지원 씨"; elsewhere someone reads it again;
 * - where it is a part of a place or of what is named after someone, "شارع
 *   محمد", "美咲町": it is no one's.
 *
 * Japanese and Chinese part no words, and Korean ends them with a particle:
 * a name is looked for among the letters there ({@link givenNamesIn}), by
 * what stands on each side of it. One with letters of its script on both,
 * "更新一覧" that holds a 新一, may be the end of a word and the start of
 * another; one of a single letter, "明", is one wherever nobody is called.
 *
 * Pure: a text and where the name stands in it, or the names to look for in it.
 */

import type { SaysThere } from './besideAWordName.js';
import { mayNameThem, namesNoOther, namesThemAgain } from './firstNameAgain.js';
import { namesThemAlone } from './firstNameAlone.js';
import { isAWordWithNoCapital, lettersAlone } from './wordsWithNoCapital.js';

/** A first letter that has neither a capital nor a lower case. */
const NO_CAPITAL = /^\p{Lo}/u;

/** Whether a name is written in a script that has no capitals. */
export const hasNoCapitals = (name: string): boolean => NO_CAPITAL.test(name);

const ABJAD = /^[\p{Script=Arabic}\p{Script=Hebrew}]/u;
const HANGUL = /^\p{Script=Hangul}/u;
const EAST_ASIA = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** How far before and after a name what stands beside it is read. */
const REACH = 40;

/** The word before a name, its title's dot or its quotes with it: `ד"ר`, "د.". */
const WORD_BEFORE = /([\p{L}\p{M}][\p{L}\p{M}'"\u2019\u05f3\u05f4]*)[.,:،]?\s+$/u;
const WORD_AFTER = /^\s+([\p{L}\p{M}]+)/u;

const wordSet = (list: string): ReadonlySet<string> =>
  new Set(list.trim().split(/\s+/).map(lettersAlone));

/** What someone does in Arabic and in Hebrew, before their name or after it, and no one does to a thing: called, said, came. */
const ACTS = wordSet(`
  اتصل اتصلت كلمني كلمتني قال قالت أكد أكدت وافق وافقت حضر حضرت أجاب أجابت سأل سألت أبلغ أبلغت
  התקשר התקשרה דיבר דיברה אמר אמרה ענה ענתה חזר חזרה הגיע הגיעה
`);

/** And after it alone: before it, each may say what was asked or sent, "כתבה שיר". */
const ACTS_AFTER = wordSet(`
  طلب طلبت أرسل أرسلت رد ردت ذكر ذكرت كتب كتبت وقع وقعت
  ביקש ביקשה כתב כתבה שלח שלחה אישר אישרה חתם חתמה ביטל ביטלה
`);

/** What stands before someone in them: a title, a greeting, whom one called or told. */
const SOMEONE_BEFORE = wordSet(`
  السيد السيدة سيد سيدة الآنسة آنسة الأستاذ الأستاذة أستاذ أستاذة الدكتور الدكتورة دكتور دكتورة د
  المهندس المهندسة الشيخ الحاج الحاجة الأخ الأخت مدام عزيزي عزيزتي مرحبا أهلا شكرا يا
  كلمت راسلت أخبرت
  מר גב גברת הגברת דר פרופ שלום היי הי לכבוד דיברתי התקשרתי עדכנתי
`);

/** "To me", "on me" and "his" after any verb: "אמר לי", "اتصل علي". */
const ALSO_AFTER_A_VERB = wordSet('לי שלו אלה علي على');

/** What is named after someone in them: a street, a mosque, a school. "Father of", "son of" say someone else. */
const NAMED_AFTER = wordSet(`
  شارع مسجد جامع مدرسة مستشفى جامعة ميدان ساحة طريق مطار حي مدينة معهد سيدنا النبي
  רחוב רח שדרות שד כיכר סמטת בית קיבוץ מושב
`);
const KIN_BEFORE = wordSet('أبو أبي أم ابن بن بنت آل אבו אבי בן בת');

/** An abjad's name of two letters is the start of a word as often: "רן", "مي". */
const ABJAD_FEWEST = 3;

function saysInAnAbjad(name: string, before: string, after: string): SaysThere {
  const previous = lettersAlone(WORD_BEFORE.exec(before)?.[1] ?? '');
  if (NAMED_AFTER.has(previous)) return 'word';
  const next = lettersAlone(WORD_AFTER.exec(after)?.[1] ?? '');
  const letters = lettersAlone(name);
  if (SOMEONE_BEFORE.has(previous)) return 'person';
  const isActing = ACTS.has(previous) || ACTS.has(next) || ACTS_AFTER.has(next);
  if (isActing && !ALSO_AFTER_A_VERB.has(letters)) return 'person';
  if (KIN_BEFORE.has(previous)) return 'either';
  return letters.length < ABJAD_FEWEST || isAWordWithNoCapital(letters) ? 'either' : 'person';
}

/** What someone is called by right after their given name, a space before it or not. */
const CALLED_AFTER =
  /^[ \u3000]?(?:様|さま|さん|氏|くん|君|ちゃん|先生|殿|先輩|女士|小姐|老师|同学|哥|姐|총무님|(?:고객|선생|사장|대표|부장|차장|과장|대리|팀장|교수|박사|원장|여사|씨)?님|씨(?![\p{Script=Hangul}])|씨(?:가|는|의|를|와|께|에게|한테|도|랑|로)|(?:양|군)(?!\p{Script=Hangul}))/u;

/** What Korean ends a name with; those no thing takes, "민준이가", "민준에게", say someone. */
const PARTICLE =
  /^(?:이|가|은|는|이는|을|를|의|이의|와|과|이와|랑|이랑|도|이도|만|로|으로|아|야|에|께서|님)?(?!\p{Script=Hangul})/u;
const PARTICLE_OF_SOMEONE =
  /^(?:이가|이는|이의|이를|이랑|이도|에게|에게서|한테|한테서|께|께서)(?!\p{Script=Hangul})/u;

/** What makes a place, a shop or a company of the name before it, or after it. */
const PLACE_AFTER =
  /^(?:[県市区町村駅郡島县镇乡省岛路街]|株式会社|有限公司|公司|銀行|病院|大学|学校|시(?!\p{L})|동(?!\p{L})|역(?!\p{L}))/u;
const COMPANY_BEFORE = /(?:会社|公司|法人|組合|銀行|大学|学校|病院|회사|은행|병원)[ \u3000]?$/u;

/** What Chinese says before someone, and after them, with no space: "请联系小明", "小明来电". */
const CALLED_BEFORE_IN_CHINESE =
  /(?:联系|聯繫|致电|致電|通知|告诉|告訴|客户|客戶|感谢|感謝|给|給|和|与|與|跟|找|问|問|请|請|叫|让|讓|由|是)$/u;
const ACTS_IN_CHINESE =
  /^(?:来电|來電|说|說|打|要|已|的|在|将|將|会|會|想|问|問|称|稱|反馈|表示|希望|确认|確認|申请|申請|投诉|回复|回覆)/u;

const KATAKANA = /[\p{Script=Katakana}ー]/u;
const HIRAGANA = /\p{Script=Hiragana}/u;
const HAN = /[\p{Script=Han}々]/u;

/** What stands after a name in Japanese that parts it from the next word: a particle, a sign, the end. */
const PARTED_AFTER =
  /^(?:は|が|を|に|の|と|も|へ|から|より|まで|で|や|です|だ|(?!\p{Script=Hiragana}))/u;

const lastLetter = (text: string): string => [...text.slice(-2)].at(-1) ?? '';

function saysInKorean(name: string, before: string, after: string): SaysThere {
  const isApart = !HANGUL.test(lastLetter(before));
  if (CALLED_AFTER.test(after)) return isApart ? 'person' : 'either';
  if (PARTICLE_OF_SOMEONE.test(after)) return isApart ? 'person' : 'word';
  if (!isApart || PLACE_AFTER.test(after) || !PARTICLE.test(after)) return 'word';
  if (COMPANY_BEFORE.test(before)) return 'either';
  return [...name].length < 2 || isAWordWithNoCapital(name) ? 'either' : 'person';
}

/** Whether the letter beside one end of a name goes on in the script of that end. */
function goesOn(own: string, beside: string): boolean {
  if (beside === '') return false;
  if (KATAKANA.test(own)) return KATAKANA.test(beside);
  return HIRAGANA.test(own) ? HIRAGANA.test(beside) : HAN.test(beside);
}

function saysInJapanese(name: string, before: string, after: string): SaysThere {
  const letters = [...name];
  const [first = '', last = ''] = [letters[0], letters.at(-1)];
  const isLedTo = goesOn(first, lastLetter(before));
  const isCalled = CALLED_AFTER.test(after);
  const isAWord = isAWordWithNoCapital(name);
  // "アン" of "アンケート" is no Anne, whatever stands beside it.
  if (KATAKANA.test(first) && isLedTo) return 'word';
  if (KATAKANA.test(last) && goesOn(last, after.charAt(0))) return 'word';
  if (PLACE_AFTER.test(after)) return 'word';
  if (letters.length < 2) {
    if (isLedTo) return 'word';
    if (isCalled) return 'person';
    return goesOn(last, after.charAt(0)) || HIRAGANA.test(first) ? 'word' : 'either';
  }
  if (isCalled) return isLedTo && (isAWord || !HAN.test(first)) ? 'either' : 'person';
  // "おはなし" holds a はな.
  if (HIRAGANA.test(first) && isLedTo && letters.length < 3) return 'word';
  if (isAWord || COMPANY_BEFORE.test(before)) return 'either';
  if (HIRAGANA.test(last)) {
    if (!PARTED_AFTER.test(after)) return isLedTo ? 'word' : 'either';
    return isLedTo || (HIRAGANA.test(first) && letters.length < 3) ? 'either' : 'person';
  }
  if (!isLedTo || !HAN.test(after.charAt(0))) return 'person';
  return CALLED_BEFORE_IN_CHINESE.test(before) || ACTS_IN_CHINESE.test(after) ? 'person' : 'either';
}

/**
 * What a first name that stands alone says, in one of these scripts whose
 * words the module knows; undefined in any other.
 *
 * @param text - The text, its spaces and hyphens written as such (`withPlainSeparators`).
 */
export function saysWithNoCapital(text: string, start: number, end: number): SaysThere | undefined {
  const name = text.slice(start, end);
  const isInAnAbjad = ABJAD.test(name);
  if (!isInAnAbjad && !EAST_ASIA.test(name)) return undefined;
  const before = text.slice(Math.max(0, start - REACH), start);
  const after = text.slice(end, end + REACH);
  if (isInAnAbjad) return saysInAnAbjad(name, before, after);
  const said = name.normalize('NFC');
  return HANGUL.test(name)
    ? saysInKorean(said, before, after)
    : saysInJapanese(said, before, after);
}

/** Whether a first name names its person where it stands in a text. */
type NamesThem = (text: string, start: number, end: number) => boolean;

/** The same question asked in any script, `orMay` where a word of the sentence is one as well. */
const inAnyScript =
  (namesThem: NamesThem, orMay = false): NamesThem =>
  (text, start, end) => {
    const says = saysWithNoCapital(text, start, end);
    if (says === undefined) return namesThem(text, start, end);
    return says === 'person' || (orMay && says === 'either');
  };

/** The questions a first name alone is asked in a run that anonymizes everything, whatever its script. */
export const NAMES_THEM = inAnyScript(namesThemAlone);
export const NAMES_THEM_AGAIN = inAnyScript(namesThemAgain);
export const NAMES_NO_OTHER = inAnyScript(namesNoOther);
export const MAY_NAME_THEM = inAnyScript(mayNameThem, true);

/** A given name found among the letters of a text, and whether it surely is someone's there. */
export interface GivenNameFound<T> {
  start: number;
  end: number;
  of: T;
  isSure: boolean;
}

/**
 * The given names a text of Japanese, Chinese or Korean holds, wherever a word
 * of it starts: "美咲さんから", "민준이가". A place, and a part of a longer word,
 * is none.
 *
 * @param given - Those the text is about, by their one word in its letters.
 */
export function givenNamesIn<T>(
  text: string,
  given: ReadonlyArray<{ name: string; of: T }>,
): Array<GivenNameFound<T>> {
  const found: Array<GivenNameFound<T>> = [];
  for (const { name, of } of given) {
    if (name === '' || !EAST_ASIA.test(name)) continue;
    for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + name.length)) {
      const says = saysWithNoCapital(text, at, at + name.length);
      if (says === 'person' || says === 'either') {
        found.push({ start: at, end: at + name.length, of, isSure: says === 'person' });
      }
    }
  }
  // The longest of those that start together, "美咲子" before "美咲".
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  let past = 0;
  return found.filter(({ start, end }) => {
    if (start < past) return false;
    past = end;
    return true;
  });
}
