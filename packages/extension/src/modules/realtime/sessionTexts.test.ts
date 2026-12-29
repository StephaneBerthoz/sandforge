import { describe, it, expect } from 'vitest';
import { LIMIT_TEXTS } from '../../core/common/governorLimit';
import { hostBundle } from '../../test/sayIn';
import { RULE_TEXTS, SESSION_TEXTS } from './sessionTexts';

const LANGUAGES = ['fr', 'de', 'es', 'ja', 'pt-br'] as const;
const TEXTS = [SESSION_TEXTS, LIMIT_TEXTS, RULE_TEXTS].flatMap((texts) => Object.values(texts));

/** The names a text puts values at, each once. */
const namesOf = (text: string) =>
  [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]))].sort();

describe('the texts of a Real-Time session', () => {
  it('are in the English bundle as they are written', () => {
    const english = hostBundle();
    expect(TEXTS.filter((text) => english[text] !== text)).toEqual([]);
  });

  it.each(LANGUAGES)('are said in %s, with the values the English one gives', (language) => {
    const bundle = hostBundle(language);
    // A text of values alone, as `{object}: {note}`, has no word to translate.
    const worded = TEXTS.filter((text) => /[a-z]/i.test(text.replace(/\{\w+\}/g, '')));

    expect(worded.length).toBeGreaterThan(50);
    // German calls a suffix so too.
    const same = worded.filter((text) => (bundle[text] ?? text) === text);
    expect(same).toEqual(language === 'de' ? [RULE_TEXTS.suffix] : []);
    expect(
      TEXTS.filter((text) => namesOf(bundle[text] ?? '').join() !== namesOf(text).join()),
    ).toEqual([]);
  });

  it('count nothing with a bracketed plural', () => {
    const bundles = [hostBundle(), ...LANGUAGES.map((language) => hostBundle(language))];
    expect(
      bundles
        .flatMap((bundle) => TEXTS.map((text) => bundle[text] ?? ''))
        .filter((text) => /\w\((?:s|e|n|en|es|x)\)/.test(text)),
    ).toEqual([]);
  });
});
