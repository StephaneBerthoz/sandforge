import { describe, expect, it } from 'vitest';
import type { ListedAnonymizationTemplate } from '@sandforge/shared';

import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { inPageWords } from './automaticTemplateWords';

const template = (over: Partial<ListedAnonymizationTemplate>): ListedAnonymizationTemplate => ({
  id: 'tpl-gdpr-standard',
  name: 'GDPR Standard',
  description: 'Masks the contacts.',
  complianceFramework: 'gdpr',
  rules: [],
  ...over,
});

describe('inPageWords', () => {
  it('names the automatic template in the language of the panel, and no other', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      const [standard, automatic] = inPageWords(i18n.t, [
        template({}),
        template({ id: 'tpl-auto-personal', name: 'From the host', automatic: true }),
      ]);

      expect(standard).toEqual(template({}));
      expect(automatic.id).toBe('tpl-auto-personal');
      expect(automatic.name).toBe('Champs personnels reconnus (automatique)');
      expect(automatic.description).toContain(
        'un champ qu’il ne reconnaît pas gardent leur valeur',
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });
});
