import { afterEach, describe, expect, it } from 'vitest';
import i18n from '../i18n';
import de from '../i18n/locales/de.json';
import en from '../i18n/locales/en.json';
import es from '../i18n/locales/es.json';
import fr from '../i18n/locales/fr.json';
import ja from '../i18n/locales/ja.json';
import ptBR from '../i18n/locales/pt-BR.json';
import { NOTIFICATION_CODE_KEYS, codedWords, noticesWords } from './hostNotices';

const LOCALES = { en, fr, de, es, ja, 'pt-BR': ptBR };
const t = (key: string, options?: Record<string, unknown>): string => i18n.t(key, options ?? {});
const NOT_TOLD = { code: 'MASKING_NOT_TOLD', params: { object: 'Contact', why: 'QUERY_TIMEOUT' } };

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('codedWords', () => {
  const FAILED = { code: 'SYNC_SCHEDULE_FAILED', params: { name: 'Nightly' } };
  const asItCame = (text: string): string => text;

  it('holds each reason given, closed as a sentence, in the words of its code', () => {
    expect(codedWords({ ...FAILED, said: ['a failed', 'b failed.'] }, t, asItCame)).toBe(
      'Nightly: a failed. b failed.',
    );
    expect(codedWords({ ...FAILED, said: ['失敗しました'] }, t, asItCame)).toBe(
      'Nightly: 失敗しました。',
    );
  });

  it('says so where no reason was given', () => {
    expect(codedWords(FAILED, t, asItCame)).toBe(
      'Nightly: the run failed. Its entry in the sync history has the details.',
    );
  });

  it('says nothing of a code it does not know, or of one that is nothing without its reason', () => {
    expect(codedWords({ code: 'NOT_A_CODE' }, t, asItCame)).toBeUndefined();
    expect(codedWords({ code: 'AUTOPILOT_SCAN_FAILED' }, t, asItCame)).toBeUndefined();
    expect(codedWords({}, t, asItCame)).toBeUndefined();
  });
});

describe('noticesWords', () => {
  it('words each notice by its code, its numbers as the language writes them', () => {
    const [notTold, sets, ...more] = noticesWords(
      [
        NOT_TOLD,
        { code: 'DUPLICATE_SETS_WRITTEN', params: { count: 1200, formatted: 1200 } },
        { code: 'NOT_A_CODE', params: {} },
      ],
      t,
    );
    expect(notTold).toMatch(
      /^Which Contact records came back .* could not be read \(QUERY_TIMEOUT\).* as a new run/,
    );
    expect(sets).toContain('1,200 duplicate record sets');
    expect(more).toEqual([]);
    expect(noticesWords(undefined, t)).toEqual([]);
  });

  it('says in French that a stopped masking was not told of what came back', async () => {
    i18n.addResourceBundle('fr', 'translation', fr);
    await i18n.changeLanguage('fr');
    expect(noticesWords([NOT_TOLD], t).join()).toMatch(
      /Contact revenus de la corbeille .* \(QUERY_TIMEOUT\).* nouvelle exécution/,
    );
  });

  it.each(Object.entries(LOCALES))('has words in %s for every code', (_locale, catalogue) => {
    const held = (key: string): unknown =>
      key
        .split('.')
        .reduce<unknown>(
          (at, part) => (at as Record<string, unknown> | undefined)?.[part],
          catalogue,
        );
    const missing = Object.values(NOTIFICATION_CODE_KEYS)
      .flatMap(({ message, title, why }) => [message, title, why])
      .filter((key) => key !== undefined && (held(key) ?? held(`${key}_other`)) === undefined);
    expect(missing).toEqual([]);
  });
});
