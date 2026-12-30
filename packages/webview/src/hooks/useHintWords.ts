import { useTranslation } from 'react-i18next';
import type { ErrorHint } from '@sandforge/shared';
import { withEnglish } from '../i18n/englishNamespaces';
import { hintNotSaid } from '../utils/connectionWords';
import { loadOnce, useLoaded, type Thenable } from '../utils/loadOnce';

type HintWords = typeof import('../components/ui/hintWords');

/**
 * What an error means and what to do next is said of a hundred of them, 50 kB
 * of English no page shows before an error is: fetched by the first hint.
 */
export const loadHintWords = loadOnce(
  withEnglish(() => import('../components/ui/hintWords'), ['errors']),
);

/** Nothing is explained: no words are fetched. */
const nothingToSay = (): Thenable<HintWords> => ({ then: () => undefined });

/**
 * The words of a hint, once they are in. Until then, and when they could not
 * be fetched, a hint is not drawn: the org's own words stand above it.
 *
 * @param any - Whether there is a hint to say at all: its words are fetched then.
 */
export function useHintWords(any = true): HintWords | undefined {
  return useLoaded(any ? loadHintWords : nothingToSay);
}

/**
 * The hint under a message, as {@link hintNotSaid} keeps it, once its words
 * are in: whether the message says its way out already is read from them.
 */
export function useHintNotSaid(hint: ErrorHint | null, message: string): ErrorHint | null {
  const { t } = useTranslation();
  const words = useHintWords(hint !== null);
  return words ? hintNotSaid(hint, message, t) : null;
}
