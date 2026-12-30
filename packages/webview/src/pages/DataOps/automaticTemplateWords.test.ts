import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
  it('describes a template that ships in the language of the panel, and names the automatic one in it', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      const [standard, automatic] = inPageWords(i18n.t, [
        template({}),
        template({ id: 'tpl-auto-personal', name: 'From the host', automatic: true }),
      ]);

      expect(standard).toEqual(template({ description: fr.dataops.shipped.gdprStandard }));
      expect(automatic.id).toBe('tpl-auto-personal');
      expect(automatic.name).toBe('Champs personnels reconnus (automatique)');
      expect(automatic.description).toContain(
        'un champ qu’il ne reconnaît pas gardent leur valeur',
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('keeps the words of a template saved under an id that ships', () => {
    const saved = template({ saved: true });
    expect(inPageWords(i18n.t, [saved])).toEqual([saved]);
  });

  it('describes every template that ships, in English word for word', () => {
    const shipped = readFileSync(
      join(__dirname, '../../../../extension/src/bridge/templates/anonymizationTemplates.ts'),
      'utf8',
    );
    const ids = [...shipped.matchAll(/^ {4}id: '([^']+)'/gm)].map(([, id]) => id);
    expect(ids.length).toBeGreaterThan(4);
    // The source joins a long description over two lines.
    const joined = shipped.replace(/' \+\n\s*'/g, '');
    for (const listed of inPageWords(
      i18n.t,
      ids.map((id) => template({ id, description: '' })),
    )) {
      expect(listed.description).not.toBe('');
      expect(joined).toContain(`'${listed.description}'`);
    }
  });
});
