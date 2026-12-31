/**
 * Whether the digits a key names are someone's phone: `{"msisdn":33612345678}`,
 * `{"from":2125550147}`, `caller_id=2125550147`.
 *
 * A body of a call holds its numbers with no quotes, and an identifier, an
 * amount or a time is written so as often. Read as none of anyone's, the
 * phones of a call and of a message were kept in clear, whatever their key
 * said. A key says it in one of three ways:
 * - it names a phone, or a line a call is made from: any number of it is one;
 * - it says who is called or written to, "from", "recipient": one with the
 *   digits of a phone is, but for a time and a day, `{"from":1767225600}`;
 * - it says whose or which number it is, "customer", "number", "contact id": a
 *   mobile after the code of its country is.
 *
 * Pure: a key and digits in, a boolean out.
 */

import { namesAPhone } from '@sandforge/shared';

import { apiNameWords } from '../../core/precheck/PIIDetector.js';
import { dateAt } from './datesInText.js';

/** How far before a key what says that it is a phone's is read: `{"phones":[{"type":"home","number":`. */
export const BEFORE_ITS_KEY = 60;

const aWord = (words: string): RegExp => new RegExp(`(?:^| )(?:${words})(?: |$)`);

/** The line a call is made from or to. */
const A_LINE = aWord('msisdn|ani|dnis|clid|callers?|callees?|wa id');
/** Things sold and counted as well, whose number has the digits of a phone where no other word says so. */
const SOLD = aWord('mobiles?|mob|cell|cel|portables?|handy');
const SAYS_A_PHONE = /phone|telef|fax|(?:^| )tel(?: |$)/;
/** What is sent to a phone, and counted and dated too. */
const A_MESSAGE = aWord('sms|mms|whatsapp|viber');

/** Who is called or written to, and where someone is. */
const WHO_IS_CALLED = aWord(
  'from|to|recipients?|senders?|contacts?|destinations?|dest|dst|src|sources?|origins?|originators?|targets?|' +
    'signal|telegram|dial|diall?ed|call|called|calling|call ?back|subscribers?|' +
    'home|work|office|private|emergency|alternate|evening|daytime|' +
    'appelants?|appeles?|destinataires?|expediteurs?|empf(?:ae|a)nger|absender|r(?:ue|u)ckruf(?:nummer)?|' +
    'destinatari[oa]?s?|remitentes?|remetentes?|mittente',
);

/** Whose number it is, or a number and no more. */
const WHOSE = aWord(
  'numbers?|numeros?|nummer|num|nr|no|user|username|login|customer|client|guest|patient|member|participant|' +
    'person|owner|driver|agent|employee|caregiver|parent|primary|secondary|main|peer|party|chat|address|' +
    'line|value|remote|recipient|sender|contact|subscriber|from|to',
);

/** What a key holds of a phone or of a call that is no number to dial, by its last word. */
const ANOTHER_THING =
  /(?:^| )(?:ids?|uuid|sid|type|status|state|code|count|counts|total|duration|length|size|seconds|ms|time|timestamp|ts|date|at|on|price|cost|amount|version|model|ext|extension|index|offset|page)$/;
/** The two whose "id" is a phone. */
const A_LINES_ID = /(?:^| )(?:caller|wa) id$/;

/** What says, before a key, that it is of a phone. */
const OF_A_PHONE = /phone|mobile|(?<![a-z])(?:tel|fax|sms|calls?|caller|contacts?)(?![a-z])/i;

/** A phone's digits with no zero or country code before them, as North America writes ten. */
const OF_NORTH_AMERICA = /^1?[2-9]\d{2}[2-9]\d{6}$/;

/** The digits of a mobile after the code of its country, which few numbers start with. */
const OF_A_COUNTRY = new RegExp(
  `^(?:${[
    String.raw`33[67]\d{8}`,
    String.raw`447\d{9}`,
    String.raw`491[5-7]\d{8,9}`,
    String.raw`34[67]\d{8}`,
    String.raw`393\d{8,9}`,
    String.raw`3519\d{8}`,
    String.raw`3538\d{8}`,
    String.raw`324\d{8}`,
    String.raw`316\d{8}`,
    String.raw`417\d{8}`,
    String.raw`436\d{8,10}`,
    String.raw`467\d{8}`,
    String.raw`48[5-7]\d{8}`,
    String.raw`79\d{9}`,
    String.raw`905\d{9}`,
    String.raw`2126\d{8}`,
    String.raw`213[5-7]\d{8}`,
    String.raw`614\d{8}`,
    String.raw`81[789]0\d{8}`,
    String.raw`861[3-9]\d{9}`,
    String.raw`91[6-9]\d{9}`,
    String.raw`52\d{10}`,
    String.raw`55\d{2}9\d{8}`,
  ].join('|')})$`,
);

/** Whether digits are those of a mobile after the code of its country. */
export const isAMobileOfACountry = (digits: string): boolean => OF_A_COUNTRY.test(digits);

/** The least and the most digits of a phone a key says to be one, and the least where it may be another number. */
const LEAST_DIGITS = 9;
const LEAST_OF_A_CALL = 10;
const MOST_DIGITS = 15;

/** The seconds and the milliseconds since 1970, the first of a German mobile's digits among those of now. */
const A_TIME = /^1(?:\d{9}|\d{12})$/;
const NO_MOBILE = /^1(?:[0-489]\d{8}|\d{12})$/;

/** Whether digits are a day, its hour with it or not. */
const isADay = (digits: string): boolean =>
  dateAt(digits, 0, { isFirst: true, isAfterADay: false }) === digits.length;

/**
 * Whether a number under a key is someone's phone (see the module's comment).
 *
 * @param key - The name of the key as it is written, or its words.
 * @param digits - The digits of its value, no other sign among them.
 * @param before - What stands before the key.
 */
export function isAPhoneUnder(key: string, digits: string, before = ''): boolean {
  if (digits.length < LEAST_DIGITS || digits.length > MOST_DIGITS || /\D/.test(digits))
    return false;
  const plain = key.normalize('NFD').replace(/\p{M}/gu, '');
  const words = apiNameWords(plain).filter((word) => /\D/.test(word));
  const name = words.join(' ');
  const isAnId = / ids?$/.test(name) && !A_LINES_ID.test(name);
  if (isAnId) return WHOSE.test(name) && OF_A_COUNTRY.test(digits);
  if (ANOTHER_THING.test(name) && !A_LINES_ID.test(name)) return false;
  const isWhole = digits.length >= LEAST_OF_A_CALL && !isADay(digits);
  if (SOLD.test(name) && !SAYS_A_PHONE.test(name)) return isWhole && !NO_MOBILE.test(digits);
  const isAMessage = A_MESSAGE.test(name);
  if (A_LINE.test(name) || (!isAMessage && namesAPhone(words.join('_')))) {
    return !/^1\d{12}$/.test(digits);
  }
  if (isAMessage || WHO_IS_CALLED.test(name)) return isWhole && !A_TIME.test(digits);
  if (!WHOSE.test(name)) return false;
  return OF_A_COUNTRY.test(digits) || (OF_NORTH_AMERICA.test(digits) && OF_A_PHONE.test(before));
}
