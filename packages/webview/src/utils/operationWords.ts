import i18n, { type TFunction } from 'i18next';
import { runOperationWords, syncOperationWords } from '@sandforge/shared';
import { formatNumber } from './formatters';

/**
 * What a run, or the step it is at, is called in the language of the panel.
 * The words of a run nothing recognizes are given back as they came, and so,
 * in English, are those the panel says less in than the run wrote.
 *
 * @param t - The panel's translator.
 * @param text - The description or the step as the extension sends it.
 */
export function operationText(t: TFunction, text: string): string {
  const sync = syncOperationWords(text);
  if (sync) return t(sync.key, { ...sync.params });
  const run = runOperationWords(text);
  if (!run) return text;
  if (run.partly && (i18n.resolvedLanguage ?? i18n.language) === 'en') return text;
  const params: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(run.params)) {
    // `count` chooses the plural: it stays the number it is.
    params[name] = typeof value === 'number' && name !== 'count' ? formatNumber(value) : value;
  }
  return t(run.key, params);
}
