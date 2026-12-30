import i18n, { type TFunction } from 'i18next';
import { runOperationWords, syncOperationWords, type RunOperationPart } from '@sandforge/shared';
import { formatNumber } from './formatters';

/** One thing a line says, its counts written as the language of the panel writes them. */
function said(t: TFunction, { key, params }: RunOperationPart): string {
  const held: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(params)) {
    // `count` chooses the plural: it stays the number it is.
    held[name] = typeof value === 'number' && name !== 'count' ? formatNumber(value) : value;
  }
  // A part counts one thing, under `number`: "1 écrit" beside "3 écrits".
  if (held.count === undefined && typeof params.number === 'number') held.count = params.number;
  return t(key, held);
}

/**
 * What a run, or the step it is at, is called in the language of the panel:
 * its name, then what its line counts and why, part by part. What of it no
 * wording recognizes — an org's own message, a note rarely written — ends it
 * as the run wrote it: said by its name alone, a clone that had refused
 * twelve accounts read as ended, and an object skipped, as skipped for no
 * reason. The words of a run nothing recognizes are given back as they came,
 * and so, in English, are those whose name says less than the run wrote.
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
  const words = [run, ...(run.parts ?? [])]
    .map((part) => said(t, part))
    .join(t('common.list.separator'));
  return run.asWritten === undefined ? words : `${words} — ${run.asWritten}`;
}
