/**
 * The readers of a text, made to work a few milliseconds on each, as the body
 * of an email makes them, and to say how many they read: what tells whether a
 * run gives the process back between two of its records, and hears its Cancel
 * there.
 *
 * Only the texts that start with {@link LONG} are so read: the names and the
 * companies of the same records cost what they do.
 *
 * Used as the factory of a `vi.mock` of each reader:
 *
 *   vi.mock('…/textRedaction.js', async (original) =>
 *     (await import('…/textsRead.js')).longText(original),
 *   );
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

type TextRedaction = typeof import('../modules/dataops/textRedaction.js');
type ShortTextRedaction = typeof import('../modules/dataops/shortTextRedaction.js');

/** What a text read slowly starts with. */
export const LONG = 'Rappel';

/** How long a reader works on one, in milliseconds. */
export const WORK_MS = 3;

const reading = { count: 0, cancelAt: 0, cancel: (): void => undefined };

/** How many such texts were read since {@link startReading}. */
export const textsRead = (): number => reading.count;

/**
 * Count from none.
 *
 * @param cancelAt - The text after which `cancel` is called, on the next turn
 *   of the process, as the click of a person comes: a run that holds the
 *   process to its last record hears it once all are read.
 */
export function startReading(cancelAt = 0, cancel = (): void => undefined): void {
  Object.assign(reading, { count: 0, cancelAt, cancel });
}

function workOn(text: string): void {
  if (!text.startsWith(LONG)) return;
  const until = performance.now() + WORK_MS;
  while (performance.now() < until);
  reading.count++;
  if (reading.count === reading.cancelAt) setImmediate(reading.cancel);
}

/** `textRedaction.js`, its reader made slow. */
export async function longText(original: () => Promise<unknown>): Promise<TextRedaction> {
  const actual = (await original()) as TextRedaction;
  const redactText: TextRedaction['redactText'] = (text, options) => {
    workOn(text);
    return actual.redactText(text, options);
  };
  return { ...actual, redactText };
}

/** `shortTextRedaction.js`, its reader made slow. */
export async function shortText(original: () => Promise<unknown>): Promise<ShortTextRedaction> {
  const actual = (await original()) as ShortTextRedaction;
  const redactShortText: ShortTextRedaction['redactShortText'] = (text, options) => {
    workOn(text);
    return actual.redactShortText(text, options);
  };
  return { ...actual, redactShortText };
}
