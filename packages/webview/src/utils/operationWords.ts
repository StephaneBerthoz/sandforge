import type { TFunction } from 'i18next';
import { syncOperationWords } from '@sandforge/shared';

/**
 * What a run, or the step it is at, is called in the language of the panel.
 * The words of a run nothing recognizes are given back as they came.
 *
 * @param t - The panel's translator.
 * @param text - The description or the step as the extension sends it.
 */
export function operationText(t: TFunction, text: string): string {
  const words = syncOperationWords(text);
  return words ? t(words.key, { ...words.params }) : text;
}
