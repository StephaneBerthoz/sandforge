import type { TFunction } from 'i18next';
import { afterEach, describe, expect, it } from 'vitest';
import i18n from '../i18n';
import fr from '../i18n/locales/fr.json';
import ja from '../i18n/locales/ja.json';
import { listWords, withItsPackage } from './listWords';

describe('listWords', () => {
  const t = (key: string): string => i18n.t(key);

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('joins the words as English lists them', () => {
    expect(listWords([], t)).toBe('');
    expect(listWords(['Contact'], t)).toBe('Contact');
    expect(listWords(['Contact', 'Case'], t)).toBe('Contact and Case');
    expect(listWords(['Account', 'Contact', 'Case'], t)).toBe('Account, Contact and Case');
  });

  it('joins them with the separators of the language the panel is set to', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    expect(listWords(['Account', 'Contact', 'Case'], t)).toBe('Account, Contact et Case');

    i18n.addResourceBundle('ja', 'translation', ja, true, true);
    await i18n.changeLanguage('ja');
    expect(listWords(['Account', 'Contact', 'Case'], t)).toBe('Account、Contact、Case');
  });
});

describe('withItsPackage', () => {
  const t = ((key: string, values: Record<string, string>) =>
    `${key} ${JSON.stringify(values)}`) as unknown as TFunction;

  it('names the package that hides what a flow does, and leaves the name of any other as it is', () => {
    expect(withItsPackage(t, '“Reminder”', 'shelter_kit')).toBe(
      'common.hiddenByPackage {"name":"“Reminder”","package":"shelter_kit"}',
    );
    expect(withItsPackage(t, '“Reminder”', undefined)).toBe('“Reminder”');
  });
});
