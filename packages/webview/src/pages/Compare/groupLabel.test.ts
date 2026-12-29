import { describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { CATEGORY_GROUPS } from './CategorySelector';
import { GROUP_ORDER } from './enrichDiffs';
import { groupLabel } from './groupLabel';

describe('groupLabel', () => {
  it('names every group of changes, and by the words of its category', () => {
    for (const group of GROUP_ORDER) {
      const category = CATEGORY_GROUPS.find(({ label }) => label === group);
      expect(groupLabel(i18n.t, group)).toBe(category ? i18n.t(category.labelKey) : 'Other');
    }
    expect(groupLabel(i18n.t, 'Something else')).toBe('Something else');
  });

  it('says them in the language of the interface', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      expect(groupLabel(i18n.t, 'Automation')).toBe('Automatisation');
      expect(groupLabel(i18n.t, 'Other')).toBe('Autre');
    } finally {
      await i18n.changeLanguage('en');
    }
  });
});
