import { afterEach, describe, expect, it } from 'vitest';
import { FORGE_ANONYMIZATION_PRESETS } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { presetWords, presetsInPageWords } from './presetWords';

const inFrench = async (): Promise<void> => {
  i18n.addResourceBundle('fr', 'translation', fr, true, true);
  await i18n.changeLanguage('fr');
};

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('the anonymization presets', () => {
  it('read in English as they ship, word for word', () => {
    expect(presetsInPageWords(i18n.t)).toEqual(
      FORGE_ANONYMIZATION_PRESETS.map(({ id, name, description }) => ({ id, name, description })),
    );
  });

  it('are named and described in French on a French page', async () => {
    await inFrench();
    for (const { id, name, description } of FORGE_ANONYMIZATION_PRESETS) {
      const said = presetWords(i18n.t, id);
      expect(said?.name).not.toBe(name);
      expect(said?.description).not.toBe(description);
      expect(said?.description).not.toContain('forge.presets');
    }
    expect(presetWords(i18n.t, 'preset:none')).toBeUndefined();
  });
});
