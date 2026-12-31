import { useCallback } from 'react';
// The i18next singleton, as useMessageResponse reads it: hook tests mock react-i18next.
import i18n from 'i18next';
import { useTranslation } from 'react-i18next';
import { withEnglish } from '../i18n/englishNamespaces';
import { notInEnglish } from '../utils/interfaceLanguage';
import { withoutItsStatement } from '../utils/quotedStatement';
import { loadOnce, useLoaded, type Thenable } from '../utils/loadOnce';

type RefusalWords = typeof import('../utils/refusalWords');

/**
 * What SandForge refuses is said by the words of every module: more than a
 * page parses before it paints, so fetched by the first refusal shown.
 */
export const loadRefusalWords = loadOnce(
  withEnglish(() => import('../utils/refusalWords'), ['refusals', 'runNotes']),
);

/**
 * A refusal no code and no page words, in the interface language when its
 * sentence is known: for what keeps the words of a refusal rather than draws it.
 */
export async function refusalSaid(message: string): Promise<string> {
  const { refusalText } = await loadRefusalWords();
  return refusalText(i18n.t, message);
}

/** Nothing is refused, or in the words the page speaks: no other is fetched. */
const asItCame = (): Thenable<RefusalWords> => ({ then: () => undefined });

/**
 * How a refusal is said in the interface language, for a part that draws
 * several: as the extension wrote it in English, until the words are in, and
 * when they could not be fetched. What an org said is said without the
 * statement it quotes.
 *
 * @param any - Whether the part draws a refusal at all: its words are fetched then.
 */
export function useSayRefusal(any: boolean): (text: string) => string {
  const { t } = useTranslation();
  const wanted = any && notInEnglish();
  const words = useLoaded(wanted ? loadRefusalWords : asItCame);
  return useCallback(
    (text) => withoutItsStatement(wanted && words ? words.refusalText(t, text) : text),
    [t, wanted, words],
  );
}

/**
 * A refusal in the interface language: see {@link useSayRefusal}. What is no
 * refusal, nothing or an empty text, stays so.
 */
export function useRefusalText<T extends string | null | undefined>(text: T): T | string {
  const say = useSayRefusal(Boolean(text));
  return text ? say(text) : text;
}
