/**
 * Where a day, an hour or a span of years is written in the digits of a text,
 * whatever stands beside it: "2026-12-31 14:30", "31.12.2026-15.01.2027",
 * "20261231 143005", "9.00-17.30".
 *
 * The digits of a day and those of the hour after it are one run, up to its
 * colon: read whole, "2026-12-31 14" was the ten digits of a phone, and a log,
 * the header of a quoted email and a planned visit lost their date. Each is
 * told here by itself, from where it starts.
 *
 * A phone may be written in the same groups: two figures for the year say a
 * day where nothing but an hour or another day comes after them, and spaces
 * where the groups are a day's and no more, "31 12 2026".
 *
 * Pure: a text and a place in, where the date that stands there ends.
 */

const YEAR = String.raw`(?:19|20)\d{2}`;
const MONTH = String.raw`(?:0?[1-9]|1[0-2])`;
const DAY = String.raw`(?:0?[1-9]|[12]\d|3[01])`;
/** Each of two figures. */
const MM = String.raw`(?:0[1-9]|1[0-2])`;
const DD = String.raw`(?:0[1-9]|[12]\d|3[01])`;
const HH = String.raw`(?:[01]\d|2[0-3])`;
const MINUTES = String.raw`[0-5]\d`;
const NO_MORE = String.raw`(?!\d)`;
/** A year of a machine's own time, run together with its hour: one of a birth is a person's number. */
const YEAR_OF_NOW = String.raw`20[0-4]\d`;

const sticky = (...sources: readonly string[]): readonly RegExp[] =>
  sources.map((source) => new RegExp(source, 'uy'));

/** A day with its year whole. */
const DAYS = sticky(
  String.raw`${YEAR}([-.])${MONTH}\1${DAY}${NO_MORE}`,
  String.raw`${DAY}([-.])${MONTH}\1${YEAR}${NO_MORE}`,
  String.raw`${MONTH}([-.])${DAY}\1${YEAR}${NO_MORE}`,
  // Run together, its hour with it where a machine writes it.
  `${YEAR}${MM}${DD}${NO_MORE}`,
  `${YEAR_OF_NOW}${MM}${DD}${HH}${MINUTES}(?:${MINUTES}(?:\\d{3}|\\d{6})?)?${NO_MORE}`,
);

/** The same where they are the first digits of a number: past others, they may be a part of theirs. */
const DAYS_FIRST = sticky(
  `${DD} ${MM} ${YEAR}${NO_MORE}`,
  `${YEAR} ${MM} ${DD}${NO_MORE}`,
  `${DD}${MM}${YEAR}${NO_MORE}`,
  // A month and its year, or years, up to others: "01.2026-06.2026", "2024-2025", "2023 2024 2025".
  `${MM}[.-]${YEAR} ?- ?${MM}[.-]${YEAR}${NO_MORE}`,
  `${YEAR}[.-]${MM}(?: |-| - )${YEAR}[.-]${MM}${NO_MORE}`,
  String.raw`${YEAR}(?:[ -]${YEAR}){1,12}(?![ .-]?\d)`,
);

/** A day with two figures for its year. */
const SHORT_DAYS = sticky(
  String.raw`${DAY}([-.])${MONTH}\1\d{2}${NO_MORE}`,
  String.raw`${MONTH}([-.])${DAY}\1\d{2}${NO_MORE}`,
);

/** What may come after one: no digit, a phone as France writes it, an hour, or another day. */
const AFTER_A_SHORT_DAY = new RegExp(
  String.raw`^(?![ .-]{0,3}\d)|^ 0[1-9](?:[ .-]?\d{2}){4}(?!\d)|^[ -]{1,3}(?:(?:[01]?\d|2[0-3])(?:\s?[:hH]|[.]${MINUTES}(?![\d]|[ .]\d)|\s?(?:[ap]\.?m|uhr|heures?|hrs)(?!\p{L}))|${DAY}([-.])${DAY}\1\d{2}(?![\d]|[ .-]\d))`,
  'iu',
);

/** The hour after a day, in the forms its digits run on in; its colon ends them. */
const HOURS = sticky(
  String.raw`(?:[01]?\d|2[0-4])\.${MINUTES}(?:\.${MINUTES}(?:\.\d{1,9})?)?(?!\.?\d)`,
  String.raw`${HH}-${MINUTES}(?:-${MINUTES})?${NO_MORE}`,
  String.raw`${HH} ${MINUTES}(?: ${MINUTES})?(?! ?\d)`,
);

/** From an hour to another: "9.00-17.30". */
const HOUR = String.raw`(?:[01]?\d|2[0-4])\.${MINUTES}`;
const FROM_AN_HOUR = sticky(String.raw`${HOUR} ?- ?${HOUR}(?!\d|\.\d)`);

/** A month by its name in the languages texts are written in, before a day and its year, or its year alone. */
const AFTER_A_MONTH = new RegExp(
  String.raw`(?<!\p{L})(?:` +
    'jan(?:uary|vier|uar|eiro)?|j[aä]nner|ene(?:ro)?|genn?(?:aio)?|' +
    'feb(?:ruary|ruar|rero|braio)?|f[eé]vr?(?:ier)?|fev(?:ereiro)?|' +
    'mar(?:ch|s|zo|[cç]o)?|m[aä]rz|mrz|maart|' +
    'apr(?:il|ile)?|avr(?:il)?|abr(?:il)?|' +
    'may|mai|mayo|maggio|maio|mei|mag|' +
    'jun[ei]?|juin|junio|junho|giu(?:gno)?|' +
    'jul[iy]?|juil(?:let)?|julio|julho|lug(?:lio)?|' +
    'aug(?:ust|ustus)?|ao[uû]t|ago(?:sto)?|' +
    'sept?(?:ember|embre|tember|iembre|tembre)?|set(?:embro|tembre)?|' +
    'o[ck]t(?:ober|obre|ubre|obro)?|out(?:ubro)?|ott(?:obre)?|' +
    'nov(?:ember|embre|iembre|embro)?|' +
    'de[cz](?:ember|embre|iembre)?|d[eé]c(?:embre)?|dic(?:iembre|embre)?|dez(?:ember|embro)?' +
    String.raw`)(?: de)?[.,]?[ -]$`,
  'iu',
);
const DAY_AND_YEAR = sticky(`${DAY} ${YEAR}${NO_MORE}`, `${YEAR}${NO_MORE}`);

/** A day whose first figures a slash parts from the rest: "31/12/" before "2026 14 30", "2026/12/" before "31 10.15.30". */
const AFTER_DAY_AND_MONTH = /(?<![\d/])\d{1,2}\/\d{1,2}\/$/;
const AFTER_YEAR_AND_MONTH = /(?<![\d/])(?:19|20)\d{2}\/\d{1,2}\/$/;
const LAST_OF_A_DAY = sticky(`(?:${YEAR}|\\d{2})${NO_MORE}`);
const DAY_ALONE = sticky(`${DAY}${NO_MORE}`);

/** The end of an hour its colon cut, with a fraction of its seconds: "14:" before "30 06 12 34 56 78", "14:30:" before "05.123456". */
const AFTER_AN_HOUR = /(?<![\d:])\d{1,2}:(?:\d{2}:)?$/;
const MINUTES_OR_SECONDS = sticky(
  String.raw`${MINUTES}\.\d{3,9}(?:-\d{4})?${NO_MORE}`,
  String.raw`${MINUTES}(?= )`,
);

/** A year a word says, before a count: "in 2026 12 345 visitors". */
const AFTER_A_YEAR_WORD =
  /(?<!\p{L})(?:in|en|im|em|nel|since|seit|depuis|desde|from|until|year|ann[eé]e|jahr|a[nñ]o|ano|anno|exercice|fy)[ :]$/iu;
const YEAR_ALONE = sticky(`${YEAR}(?= )`);

/** How far before a number the words that say a date are read. */
const DATE_REACH = 24;

/** The end of the first of some patterns that stands at a place; undefined where none does. */
export function endOfFirst(
  patterns: readonly RegExp[],
  text: string,
  at: number,
): number | undefined {
  for (const pattern of patterns) {
    pattern.lastIndex = at;
    if (pattern.test(text)) return pattern.lastIndex;
  }
  return undefined;
}

/** Where a place of a number stands in it. */
export interface PlaceInANumber {
  /** Whether it is its first digit, or the first past another date. */
  isFirst: boolean;
  /** Whether a day stands right before it, a sign between the two. */
  isAfterADay: boolean;
}

/** What says a date of the digits after it, by what stands before the first of them. */
function saidBefore(text: string, at: number): readonly RegExp[] {
  const before = text.slice(Math.max(0, at - DATE_REACH), at);
  if (AFTER_DAY_AND_MONTH.test(before)) return LAST_OF_A_DAY;
  if (AFTER_YEAR_AND_MONTH.test(before)) return DAY_ALONE;
  if (AFTER_AN_HOUR.test(before)) return MINUTES_OR_SECONDS;
  if (AFTER_A_MONTH.test(before)) return DAY_AND_YEAR;
  return AFTER_A_YEAR_WORD.test(before) ? YEAR_ALONE : [];
}

/**
 * Where the date, the hour or the years that stand at `at` end; undefined
 * where none does.
 *
 * @param text - Its spaces and hyphens written as such (`withPlainSeparators`).
 * @param at - A digit no other stands right before.
 */
export function dateAt(
  text: string,
  at: number,
  { isFirst, isAfterADay }: PlaceInANumber,
): number | undefined {
  const day = endOfFirst(DAYS, text, at) ?? endOfFirst(FROM_AN_HOUR, text, at);
  if (day !== undefined) return day;
  if (isAfterADay) {
    const hour = endOfFirst(HOURS, text, at);
    if (hour !== undefined) return hour;
  }
  if (!isFirst) return undefined;
  const first = endOfFirst(DAYS_FIRST, text, at);
  if (first !== undefined) return first;
  const short = endOfFirst(SHORT_DAYS, text, at);
  if (short !== undefined && AFTER_A_SHORT_DAY.test(text.slice(short, short + DATE_REACH))) {
    return short;
  }
  return endOfFirst(saidBefore(text, at), text, at);
}
