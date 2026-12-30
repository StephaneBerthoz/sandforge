import { runFailureWords } from '@sandforge/shared';
import { formatNumber } from './formatters';

/** Translates a key in the interface language. */
type Translate = (key: string, options?: Record<string, string | number>) => string;

/**
 * Why a run failed, in the interface language: the line SandForge gives of one
 * that wrote nothing, which every page showed in English. Undefined of what an
 * org answered, or of a line it does not know, which a page shows as it came.
 */
export function runFailureText(t: Translate, text: string): string | undefined {
  const failure = runFailureWords(text);
  if (failure === undefined) return undefined;
  const { key, params, cause } = failure;
  const held: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(params)) {
    if (typeof value === 'string') held[name] = value;
    else {
      // `count` chooses the plural: the figure the sentence shows is beside it.
      held[name] = name === 'count' ? value : formatNumber(value);
      held.formatted = formatNumber(value);
    }
  }
  return t(key, { ...held, ...(cause === undefined ? {} : { cause: t(cause, held) }) });
}
