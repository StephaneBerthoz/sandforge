import { maskingUntoldWords } from '@sandforge/shared';
import { refusalSentences, type Translate } from './refusalSentences';

/**
 * What stopped an act before it put back records a masking left stopped could
 * not be told of, in the interface language: undefined of any other error.
 * Any page may be answered so, which is why its words are among those every
 * panel starts with.
 */
export function maskingUntoldText(said: string, t: Translate): string | undefined {
  const words = maskingUntoldWords(said);
  return words && refusalSentences(words, t);
}
