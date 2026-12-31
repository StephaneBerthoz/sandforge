import { afterEach, describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { fieldTypeText } from './fieldTypeText';

describe('fieldTypeText', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('says a field type in the language of the interface', async () => {
    expect(fieldTypeText('string', i18n.t)).toBe('text');
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    expect(fieldTypeText('string', i18n.t)).toBe('texte');
    expect(fieldTypeText('multipicklist', i18n.t)).toBe('liste à sélection multiple');
  });

  it('reads the type whatever its case, and leaves one it has no words for as the org names it', () => {
    expect(fieldTypeText('Picklist', i18n.t)).toBe('picklist');
    expect(fieldTypeText('DataCategoryGroupReference', i18n.t)).toBe('DataCategoryGroupReference');
  });
});
