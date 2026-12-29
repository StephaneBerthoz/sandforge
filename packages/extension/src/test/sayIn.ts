import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inEnglish, type Say } from '../core/common/say.js';

/** One of the extension's own bundles, by the English text of each entry. */
export function hostBundle(language?: string): Record<string, string> {
  const file = language === undefined ? 'bundle.l10n.json' : `bundle.l10n.${language}.json`;
  return JSON.parse(readFileSync(join(__dirname, '..', '..', 'l10n', file), 'utf8')) as Record<
    string,
    string
  >;
}

/**
 * A `Say` as VS Code answers in an editor set to `language`: the shipped
 * bundle's text, and a failed test for one it lacks, which the host would show
 * in English.
 */
export function sayIn(language: string): Say {
  const bundle = hostBundle(language);
  return (text, args) => {
    const said = bundle[text];
    if (said === undefined) throw new Error(`bundle.l10n.${language}.json has no "${text}"`);
    return inEnglish(said, args);
  };
}
