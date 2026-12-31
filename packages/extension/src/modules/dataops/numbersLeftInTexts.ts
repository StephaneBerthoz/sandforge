/**
 * Whether a text a run that anonymizes everything read holds a number of
 * someone still: a social security number typed since, or one an earlier
 * version left there. A verification looked in the texts for what the records'
 * own fields held, and said nothing of any other number.
 *
 * Read by the very engines that write the texts, so that a form one replaces
 * is a form the other finds, and a code or an amount they leave is none.
 */

import { redactShortText } from './shortTextRedaction.js';
import { FICTION_PHONE_DIGITS, redactText, REDACTION_TOKENS } from './textRedaction.js';

/** The fewest digits of a value a record holds that a text may say for a number of its own. */
const FEWEST_DIGITS = 5;

/** What stands for a number of someone once a run went over a text. */
const WRITTEN_FOR_A_NUMBER = [FICTION_PHONE_DIGITS, ...Object.values(REDACTION_TOKENS)];

/** Those that hold a word that names a number, "[SSN] 885724077", which is none of the text's own. */
const TOKENS = new RegExp(
  Object.values(REDACTION_TOKENS)
    .map((token) => token.replace(/[[\]]/g, '\\$&'))
    .join('|'),
  'g',
);

/** The zero that stands for one a JSON body held bare. */
const ZERO_IN_JSON = /[:,[]\s*0(?=\s*[,}\]])/g;

/** A number no country gives, as a Sync and a frozen dataset write one (`numbersOfNoOne.ts`), its digits joined. */
const OF_NO_ONE = /(?<!\d)(?:00)?343\d{11}(?!\d)/g;

/** How many of those a text holds, whatever parts the digits of a phone. */
function writtenIn(text: string): number {
  const joined = text.replace(/(?<=\d)[ ()./-]{1,3}(?=\d)/g, '');
  const others = [text.match(ZERO_IN_JSON), joined.match(OF_NO_ONE)];
  return WRITTEN_FOR_A_NUMBER.reduce(
    (sum, one) => sum + joined.split(one).length - 1,
    others.reduce((sum, found) => sum + (found?.length ?? 0), 0),
  );
}

/** A field that holds a text, as redact reads it. */
export interface TextRead {
  name: string;
  /** Whether it is read as a text of one line, and not as a long one. */
  isOneLine: boolean;
  /** What the record's other fields hold now: a number the run made up for one stands in its texts too. */
  heldNow?: readonly unknown[];
}

/**
 * Whether redact would still replace a number in a text it went over.
 *
 * @param text - A text of an org, as it stands.
 */
export function holdsANumberOfSomeone(
  text: string,
  { name, isOneLine, heldNow = [] }: TextRead,
): boolean {
  if (!/\p{Nd}/u.test(text)) return false;
  let without = text.replace(TOKENS, '[x]');
  for (const held of heldNow) {
    if (typeof held !== 'string' || held.replace(/\D/g, '').length < FEWEST_DIGITS) continue;
    without = without.replaceAll(held, '[x]');
  }
  const options = { digest: () => '0'.repeat(64), encoded: true };
  const read = isOneLine
    ? redactShortText(without, { ...options, known: [], field: name })
    : redactText(without, { ...options, machines: true });
  return read !== without && writtenIn(read) > writtenIn(without);
}
