import { afterEach, describe, expect, it } from 'vitest';
import i18n from '../i18n';
import de from '../i18n/locales/de.json';
import en from '../i18n/locales/en.json';
import es from '../i18n/locales/es.json';
import fr from '../i18n/locales/fr.json';
import ja from '../i18n/locales/ja.json';
import ptBR from '../i18n/locales/pt-BR.json';
import { NOTIFICATION_CODE_KEYS, noticesWords } from './hostNotices';

const LOCALES = { en, fr, de, es, ja, 'pt-BR': ptBR };
const t = (key: string, options?: Record<string, unknown>): string => i18n.t(key, options ?? {});
const NOT_TOLD = { code: 'MASKING_NOT_TOLD', params: { object: 'Contact', why: 'QUERY_TIMEOUT' } };

afterEach(async () => {
  await i18n.changeLanguage('en');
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
      .flatMap(({ message, title }) => [message, title])
      .filter((key) => key !== undefined && (held(key) ?? held(`${key}_other`)) === undefined);
    expect(missing).toEqual([]);
  });
});
